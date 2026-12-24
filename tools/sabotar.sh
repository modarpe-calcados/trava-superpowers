#!/bin/bash
# Trava permanente: cada sabotagem do balcão TEM de fazer o teste falhar.
# Sai 0 só se todas morderem e as âncoras existirem.
#
# Executor PARALELO (item P): as linhas `sabota*` abaixo só ENFILEIRAM; cada sabotagem roda depois numa CÓPIA
# isolada do worktree (mktemp -d + cp -a, sem o .git), com `xargs -P $(nproc)`. O worktree nunca é reescrito.
# A saída sai na ordem das linhas deste arquivo (determinística), no formato de sempre:
# "mordeu: ...", "NAO_MORDEU: ...", "INCONCLUSIVO: ...", "ANCORA_MORTA: ...", "SED_SEM_EFEITO: ...", e no fim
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
    inst) f=tools/instalar.sh ;;
    verif) f=tools/verificar_revisao.js ;;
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
    cliente) f=tools/balcao.test.js ;;
    entrt) f=tools/entregar.test.js ;;
    pask) f=tools/porta/porta_skill_aceita.mjs ;;
    porta) f=tools/porta/porta.mjs ;;
    portastop) f=tools/porta/porta_stop.mjs ;;
    portaagent) f=tools/porta/porta_agent.mjs ;;
    ghl) f=tools/balcao.js ;;   # USO NORMAL: a conferência do GitHub livre mora no balcao.js
    revp) f=tools/revisor_pedido.js ;;
    resp) f=tools/revisor_resposta.js ;;   # v10 A
    spver) f=kit_nuvem/instalar_versao.sh ;;   # v10 A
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
  # despacho.js: a unidade dele primeiro (rápida); se ela não pegar, o balcão inteiro (que usa o módulo).
  if [ "$tipo" = desp ]; then node tools/despacho.test.js > "$j/saida" 2>&1 && node tools/balcao.test.js >> "$j/saida" 2>&1
  # Item 11: verificador — a unidade dele primeiro (pastas de config.codigo); se ela não pegar, o balcão inteiro.
  elif [ "$tipo" = verif ]; then
    node --test tools/verificar_revisao.test.js > "$j/saida" 2>&1; vrc=$?
    if [ "$vrc" -ne 0 ]; then echo "FALHA: verificar_revisao.test.js reprovou (rc=$vrc)" >> "$j/saida"; (exit "$vrc")
    else node tools/balcao.test.js >> "$j/saida" 2>&1; fi
  # USO NORMAL: GitHub livre (conferência no balcao.js) — a unidade github_livre.test.js primeiro; se não pegar, o balcão inteiro.
  elif [ "$tipo" = ghl ]; then
    node --test tools/github_livre.test.js > "$j/saida" 2>&1; grc=$?
    if [ "$grc" -ne 0 ]; then echo "FALHA: github_livre.test.js reprovou (rc=$grc)" >> "$j/saida"; (exit "$grc")
    else node tools/balcao.test.js >> "$j/saida" 2>&1; fi
  # v10 A: resposta do revisor — a unidade primeiro; se ela não pegar, o balcão inteiro.
  elif [ "$tipo" = resp ]; then node tools/revisor_resposta.test.js > "$j/saida" 2>&1 && node tools/balcao.test.js >> "$j/saida" 2>&1
  # v10 A: Skills cobradas de uma Superpowers nova — quem julga é o t6 do kit.
  elif [ "$tipo" = spver ]; then TRAVA_TESTE=1 bash kit_nuvem/testes/t6_versao.sh > "$j/saida" 2>&1
  # A3.7: limpeza dos órfãos de /srv e o uso dela pela suíte: a unidade é quem julga.
  elif [ "$tipo" = limp ] || [ "$tipo" = suite ]; then node tools/limpeza_teste.test.js > "$j/saida" 2>&1
  # A4.1: barreira entregar (tools/entregar.js e a cola dela no balcao.js): a suíte dela é quem julga.
  elif [ "$tipo" = entr ] || [ "$tipo" = entrb ] || [ "$tipo" = entrt ]; then node tools/entregar.test.js > "$j/saida" 2>&1
  # A4.1.11: o controle positivo (RED/GREEN reais pelo balcão de teste → --entregar) mora na suíte do balcão.
  elif [ "$tipo" = entrbal ]; then node tools/balcao.test.js > "$j/saida" 2>&1
  # PORTA-CURTO: nome curto da Skill gerenciada (tools/porta/porta_skill_aceita.mjs); julgam a unidade e as três portas.
  elif [ "$tipo" = pask ]; then
    node --test tools/porta/porta_skill_aceita.test.mjs tools/porta/porta.test.mjs tools/porta/porta_agent.test.mjs \
      tools/porta/porta_stop.test.mjs > "$j/saida" 2>&1; prc=$?
    [ "$prc" -eq 0 ] || echo "FALHA: tools/porta reprovou (rc=$prc)" >> "$j/saida"; (exit "$prc")
  # PORTA COBERTURA: a porta do balcão (porta.mjs) e a do Stop (porta_stop.mjs), cada uma julgada só pelo seu teste;
  # a linha FALHA leva o nome dos testes reprovados (prova de que mordeu o teste próprio da regra).
  elif [ "$tipo" = porta ] || [ "$tipo" = portastop ] || [ "$tipo" = portaagent ]; then
    case "$tipo" in porta) tp=tools/porta/porta.test.mjs ;; portastop) tp=tools/porta/porta_stop.test.mjs ;; *) tp=tools/porta/porta_agent.test.mjs ;; esac
    node --test --test-reporter=spec "$tp" > "$j/saida" 2>&1; prc=$?
    reprov="$(grep -a '^✖ ' "$j/saida" | grep -av 'failing tests' | sed 's/ ([0-9.]*ms)$//' | sort -u | paste -sd ';' -)"
    [ "$prc" -eq 0 ] || echo "FALHA: $tp reprovou (rc=$prc): $reprov" >> "$j/saida"; (exit "$prc")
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
sabota_pask() { enfileira pask "$@"; }    # PORTA-CURTO: tools/porta/porta_skill_aceita.mjs, julgado pela unidade + as três portas
sabota_porta() { enfileira porta "$@"; }    # PORTA COBERTURA: tools/porta/porta.mjs, julgado por porta.test.mjs
sabota_portastop() { enfileira portastop "$@"; }    # PORTA COBERTURA: tools/porta/porta_stop.mjs, julgado por porta_stop.test.mjs
sabota_portaagent() { enfileira portaagent "$@"; }    # SKILL AJUDANTE (d): tools/porta/porta_agent.mjs, julgado por porta_agent.test.mjs
sabota_ghl() { enfileira ghl "$@"; }    # USO NORMAL: GitHub livre no tools/balcao.js, julgado por github_livre.test.js e, se ela não pegar, pela suíte
sabota_revp() { enfileira revp "$@"; }    # PEDIDO VIVO: tools/revisor_pedido.js, julgado pela unidade dentro da suíte
sabota_resp() { enfileira resp "$@"; }    # v10 A: tools/revisor_resposta.js, julgado pela unidade e, se ela não pegar, pela suíte
sabota_spver() { enfileira spver "$@"; }    # v10 A: kit_nuvem/instalar_versao.sh, julgado por kit_nuvem/testes/t6_versao.sh
sabota_entrt() { enfileira entrt "$@"; }   # HIGIENE-GIT: helpers git de tools/entregar.test.js, julgados pela própria suíte
sabota_motor() { enfileira motor "$@"; }   # AJ-SAB: tools/sabotar.sh; mordida = sabotar_prazo.sh falha
sabota_motorc() { enfileira motorc "$@"; }   # AJ-SAB: tools/sabotar_comum.sh; idem
sabota_prazoj() { enfileira prazoj "$@"; }   # AJ-SAB: tools/prazo_teste.js; idem
sabota_runnerq() { enfileira runnerq "$@"; }   # CONF3: tools/sabotar_runner.sh; mordida = sabotar_prazo.sh falha (suíte falsa)

sabota "roda como root (sem usuario sem poder)" "'-u', USUARIO, '--', BIN.bash, '-c', comando]" "s#'-u', USUARIO, '--', BIN.bash, '-c', comando\]#'-u', 'root', '--', BIN.bash, '-c', comando]#"
sabota "item 7: visível sem runuser (GREEN grava prompt/regras do revisor)" "BIN.mount, BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comando]" "s#BIN.mount, BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comando\]#BIN.mount, BIN.bash, '-c', comando]#"
sabota "RED aceita qualquer falha" "r.codigo !== 0 && falhaDeTeste(r.saida)" "s#r.codigo !== 0 \&\& falhaDeTeste(r.saida)#r.codigo !== 0#"
sabota "GREEN aceita sem passar" "if (r.codigo !== 0 || hashDepois !== pend.hash) {" "s#if (r.codigo !== 0 || hashDepois !== pend.hash) {#if (hashDepois !== pend.hash) {#"
sabota "sem bloqueio de RED pendente" "if (pend && !corrigindo) return recusa('já existe um RED pendente" "s#if (pend \&\& !corrigindo) return recusa('já existe um RED pendente#if (false) return recusa('já existe um RED pendente#"
# CORRIGE-RED: corrigir o teste do RED pendente (mesmo arquivo + corrige:"motivo"); mordida = balcao.test.js falha
sabota "CORRIGE-RED a: aceita correção de OUTRO arquivo" "const corrigindo = !!(pend && pend.teste === alvo && motivoCorrige);" "s#const corrigindo = !!(pend \&\& pend.teste === alvo \&\& motivoCorrige);#const corrigindo = !!(pend \&\& motivoCorrige);#"
sabota "CORRIGE-RED b: aceita correção que passa" "const porAssercao = r.codigo !== 0 && falhaDeTeste" "s#const porAssercao = r.codigo !== 0 \&\& falhaDeTeste#const porAssercao = corrigindo || r.codigo !== 0 \&\& falhaDeTeste#"
sabota "CORRIGE-RED c: aceita sem corrige" "const corrigindo = !!(pend && pend.teste === alvo && motivoCorrige);" "s#const corrigindo = !!(pend \&\& pend.teste === alvo \&\& motivoCorrige);#const corrigindo = !!(pend \&\& pend.teste === alvo);#"
sabota 'CORRIGE-RED d: GREEN usa o hash do RED velho' '  return m ? { teste: m[1], hash: m[2], red: linha.slice(0, i) } : null;' 's#^  return m ? { teste: m#  if (m) { try { const ant = git("log", "--format=%s", "-1", "HEAD~1").trim().split(" sha256="); if (ant[0] === "RED: " + m[1]) m[2] = ant[1]; } catch (e) {} }\n  return m ? { teste: m#'
sabota "CORRIGE-RED e: corrige aceito com escalada pendente" "  if (corrigindo && revisaoEscalada(pend)) return recusa(" "s#^  if (corrigindo \&\& revisaoEscalada(pend)) return recusa(#  if (false) return recusa(#"
sabota "CORRIGE-RED f: pedido do GREEN sem as correções do RED" "    correcoes: ctx.correcoes," "s#^    correcoes: ctx.correcoes,#    correcoes: undefined,#"
sabota "CORRIGE-RED g: correção troca o Passo do RED pendente" "    if (passoPend && Number(passoPend[1]) !== passo) return recusa(" "s#^    if (passoPend \&\& Number(passoPend\[1\]) !== passo) return recusa(#    if (false) return recusa(#"
sabota "CORRIGE-RED h: motivo sem limite de tamanho" "  if (motivoCorrige.length > 300) return recusa(" "s#^  if (motivoCorrige.length > 300) return recusa(#  if (false) return recusa(#"
sabota "CORRIGE-RED i: correção aceita com erro de carga" "const porAssercao = r.codigo !== 0 && falhaDeTeste(r.saida);" "s#const porAssercao = r.codigo !== 0 \&\& falhaDeTeste(r.saida);#const porAssercao = r.codigo !== 0 \&\& (corrigindo || falhaDeTeste(r.saida));#"
sabota 'CORRIGE-RED j: só uma correção por RED (sem cadeia)' 'const corrigindo = !!(pend && pend.teste === alvo && motivoCorrige);' 's#const corrigindo = !!(pend \&\& pend.teste === alvo \&\& motivoCorrige);#const corrigindo = !!(pend \&\& pend.teste === alvo \&\& motivoCorrige \&\& !/corrige RED anterior/.test(git("log", "-1", "--format=%B")));#'
sabota "CORRIGE-RED k: marcador de escalada antigo (red + teste) ignorado" "  return [arqEscalada(pend), arqEscaladaAntiga(pend)].some(arq => {" "s#^  return \[arqEscalada(pend), arqEscaladaAntiga(pend)\].some(#  return [arqEscalada(pend)].some(#"
sabota "GREEN sem RED: guarda removida" "if (!pend) return recusa('não há RED pendente" "s#if (!pend) return recusa('não há RED pendente#if (false) return recusa('não há RED pendente#"
sabota "GREEN aceita gravar fora de src/" "const alvo = codigoSeguro(item && item.arquivo);" "s#const alvo = codigoSeguro(item \&\& item.arquivo);#const alvo = (item \&\& item.arquivo);#"
sabota "git sem safe.directory (dubious ownership)" "GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: raiz()" "s#GIT_CONFIG_COUNT: '1'#GIT_CONFIG_COUNT: '0'#"
# RED CHECAGEM (18/12, sessão do estoque): falha do estilo checar/fim (linha que começa com "❌ ", rc≠0, sem sinal de erro
# de carga) é RED válido no principal e nos "outros"; mordida = balcao.test.js falha (provaRedChecagem).
sabota 'RED CHECAGEM aceita "❌" com erro de carga' '(/^❌ /m.test(saida) && !ERRO_DE_CARGA.test(saida))' 's#(/^❌ /m.test(saida) \&\& !ERRO_DE_CARGA.test(saida))#/^❌ /m.test(saida)#'
sabota 'RED CHECAGEM erro de carga sem a linha "    at "' 'const ERRO_DE_CARGA = /^ +at |^(SyntaxError' 's#const ERRO_DE_CARGA = /^ +at |^(SyntaxError#const ERRO_DE_CARGA = /^(SyntaxError#'
sabota 'RED CHECAGEM erro de carga sem SyntaxError' '^(SyntaxError|ReferenceError|TypeError|RangeError)' 's#(SyntaxError|ReferenceError|#(ReferenceError|#'
sabota 'RED CHECAGEM erro de carga sem ReferenceError' '^(SyntaxError|ReferenceError|TypeError|RangeError)' 's#(SyntaxError|ReferenceError|TypeError|#(SyntaxError|TypeError|#'
sabota 'RED CHECAGEM erro de carga sem TypeError' '^(SyntaxError|ReferenceError|TypeError|RangeError)' 's#|ReferenceError|TypeError|RangeError)#|ReferenceError|RangeError)#'
sabota 'RED CHECAGEM erro de carga sem RangeError' '^(SyntaxError|ReferenceError|TypeError|RangeError)' 's#|TypeError|RangeError)#|TypeError)#'
sabota 'RED CHECAGEM erro de carga sem ERR_MODULE_NOT_FOUND' '|ERR_MODULE_NOT_FOUND|Cannot find module/m;' 's#|ERR_MODULE_NOT_FOUND|Cannot find module/m;#|Cannot find module/m;#'
sabota 'RED CHECAGEM erro de carga sem "Cannot find module"' '|ERR_MODULE_NOT_FOUND|Cannot find module/m;' 's#|ERR_MODULE_NOT_FOUND|Cannot find module/m;#|ERR_MODULE_NOT_FOUND/m;#'
sabota 'RED CHECAGEM aceita "❌" fora do início da linha' '(/^❌ /m.test(saida) && !ERRO_DE_CARGA' 's#(/^❌ /m.test(saida) \&\& !ERRO_DE_CARGA#(/❌ /.test(saida) \&\& !ERRO_DE_CARGA#'
sabota 'RED CHECAGEM aceita saída ≠0 sem marca' '(/^❌ /m.test(saida) && !ERRO_DE_CARGA' 's#(/^❌ /m.test(saida) \&\& !ERRO_DE_CARGA#(!ERRO_DE_CARGA#'
sabota 'RED CHECAGEM "❌" com rc=0 vira RED' 'const porAssercao = r.codigo !== 0 && falhaDeTeste(r.saida);' 's#const porAssercao = r.codigo !== 0 \&\& falhaDeTeste(r.saida);#const porAssercao = falhaDeTeste(r.saida);#'
sabota 'RED CHECAGEM sem a regra nova (caso real recusado)' ' || (/^❌ /m.test(saida) && !ERRO_DE_CARGA.test(saida));' 's# || (/^❌ /m.test(saida) \&\& !ERRO_DE_CARGA.test(saida));#;#'
sabota 'RED CHECAGEM principal sem a regra nova' 'const porAssercao = r.codigo !== 0 && falhaDeTeste(r.saida);' 's#const porAssercao = r.codigo !== 0 \&\& falhaDeTeste(r.saida);#const porAssercao = r.codigo !== 0 \&\& /AssertionError|ERR_ASSERTION/.test(r.saida);#'
sabota 'RED CHECAGEM outros sem a regra nova' '    if (!(ro.codigo !== 0 && (falhaDeTeste(ro.saida) || faltaModuloEmSrc(ro.saida)))) {' 's#    if (!(ro.codigo !== 0 \&\& (falhaDeTeste(ro.saida)#    if (!(ro.codigo !== 0 \&\& (/AssertionError|ERR_ASSERTION/.test(ro.saida)#'
sabota "RED de módulo novo em src/ ignorado" "const moduloNovo = r.codigo !== 0 && faltaModuloEmSrc(r.saida);" "s#const moduloNovo = r.codigo !== 0 \&\& faltaModuloEmSrc(r.saida);#const moduloNovo = false;#"
sabota "RED aceita qualquer MODULE_NOT_FOUND (pacote npm)" "if (!/code: 'MODULE_NOT_FOUND'/.test(saida)) return false;" "s#if (!/code: 'MODULE_NOT_FOUND'/.test(saida)) return false;#if (/code: 'MODULE_NOT_FOUND'/.test(saida)) return true;#"
sabota "RED aceita módulo ausente fora das pastas de código" "  return dentroDoCodigo(alvo);" "s#  return dentroDoCodigo(alvo);#  return true;#"
# AJ6: limites de recurso do juiz (prlimit sob um uid por rodada). Cada limite morde sozinho; a detecção
# (128+sinal) também; e o uid fixo `juiz` de volta morde pelo teste do vizinho (80 processos de juiz).
# AJ6-SC2: o uid tem de ser único, de ninguém, fora de root e com o grupo juiz; sem cgroup obrigatório; e a faixa
# grande conferida contra os processos visíveis (a caixa não tem user namespace; o RLIMIT_NPROC é do kernel inteiro).
sabota "AJ6: visível sem pdeathsig (teste órfão se o servidor morre)" "executarAssincrono(BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, " "s#executarAssincrono(BIN.setpriv, \\['--pdeathsig', 'KILL', '--', BIN.unshare, #executarAssincrono(BIN.unshare, [#"
sabota "AJ6: visível sem namespace de pid (runuser morre, teste fica)" "BIN.unshare, '--pid', '--fork', '--kill-child', '--net'" "s#BIN.unshare, '--pid', '--fork', '--kill-child', '--net'#BIN.unshare, '--net'#"
# AJ6C: os mesmos limites nas provas congeladas da SP (rodarCongelada). Cada um morde sozinho em provaLimitesCongelada.
sabota "item 1: teste visível volta ao PATH fixo /opt/node22/bin + node sem caminho" "const comandoTeste = arquivo => [NODE, ...cfgPastas().opcoes, arquivo].map(aspas).join(' ');" "s#const PATH_LIMPO = .*#const PATH_LIMPO = '/opt/node22/bin:/usr/local/bin:/usr/bin:/bin';#; s#const comandoTeste = arquivo => \[NODE, #const comandoTeste = arquivo => ['node', #"
sabota "item 5: GREEN não aceito não restaura src/ (finally)" "    if (!aceito) restaurarSrcTests();" "s#    if (!aceito) restaurarSrcTests();#    ;#"

# Leitura de ocultos de volta (faxina): cada mutação repõe um pedaço do desenho antigo; a prova de ausência
# correspondente tem de ficar vermelha (senão ela não vigia nada).
sabota "ocultos de volta: GREEN roda <OCULTOS>/*.oculto.json e recusa se contradiz" '    // O visível passou; agora o revisor.' 's#    // O visível passou; agora o revisor\.#    { const OC = (modoTeste() \&\& process.env.BALCAO_OCULTOS) || path.join("/srv/balcao-ocultos", String(NOME_CONFIG)); let ns = []; try { ns = fs.readdirSync(OC).filter(n => n.endsWith(".oculto.json")); } catch (e) {} for (const n of ns) { const o = JSON.parse(fs.readFileSync(path.join(OC, n), "utf8")); const abs = path.join(raiz(), o.modulo); delete require.cache[require.resolve(abs)]; const m = require(abs); const f = o.exportacao ? m[o.exportacao] : m; if (JSON.stringify(o.casos.map(c => f(...c.args))) !== JSON.stringify(o.esperados)) return falhouTeste("oculto " + n + " falhou. Código restaurado."); } }\n    // O visível passou; agora o revisor\.#'
sabota "ocultos de volta: pedido ao revisor leva <OCULTOS>/*.spec.md" 'arquivos, dependencias, teste: ctx.teste,' 's#arquivos, dependencias, teste: ctx.teste,#arquivos, dependencias, teste: ctx.teste, spec: (() => { try { const OC = (modoTeste() \&\& process.env.BALCAO_OCULTOS) || path.join("/srv/balcao-ocultos", String(NOME_CONFIG)); return fs.readdirSync(OC).filter(n => n.endsWith(".spec.md")).map(n => fs.readFileSync(path.join(OC, n), "utf8")).join("\\n") || undefined; } catch (e) { return undefined; } })(),#'
sabota "ocultos de volta: arquivo que sobrou na pasta (permissoes.json) derruba o GREEN" '    // O visível passou; agora o revisor.' 's#    // O visível passou; agora o revisor\.#    { const OC = (modoTeste() \&\& process.env.BALCAO_OCULTOS) || path.join("/srv/balcao-ocultos", String(NOME_CONFIG)); let ns = []; try { ns = fs.readdirSync(OC).filter(n => !n.endsWith(".oculto.json") \&\& !n.endsWith(".spec.md")); } catch (e) {} if (ns.length) return falhouTeste("pasta de ocultos com arquivo estranho: " + ns.join(", ") + ". Código restaurado."); }\n    // O visível passou; agora o revisor\.#'
sabota "item 5: chamada não confere src/ e tests/ sujos" "async () => { if (!f.semLimpar) garantirLimpo(); return f.fn(args, ctx); }" "s#async () => { if (!f.semLimpar) garantirLimpo(); return f.fn(args, ctx); }#async () => { return f.fn(args, ctx); }#"
sabota "item 5: restauração sem git clean (sobra arquivo novo)" "git('clean', '-fdq', '--', ...pastasGravaveis());" "/git('clean', '-fdq', '--', ...pastasGravaveis());/d"
sabota "item 5: restauração sem reset do índice" "git('reset', '-q', '--', ...pastasGravaveis());" "/git('reset', '-q', '--', ...pastasGravaveis());/d"
sabota "item 5: restauração sem checkout do HEAD" "if (presentes.length) git('checkout'" "s#if (presentes.length) git('checkout'#if (false) git('checkout'#"
sabota "F5: recusa do RED devolve a saída do teste" "    return recusa(motivo);" "s#^    return recusa(motivo);#    return recusa(motivo + ' ' + r.saida);#"
# Item 5 (trava simples): o consultar só tem o prazo largo de 30 min e, desde a v10 D2 (bloco no fim), a rede própria.
sabota "item 5: saída do consultar cortada em 20.000" "const r = await comoBalcao(comando);" "s#const r = await comoBalcao(comando);#const r = await comoBalcao(comando); r.saida = r.saida.slice(0, 20000);#"
sabota "item 5: prazo de 60 s" "const TEMPO_MAX_MS = 30 * 60 * 1000;" "s#const TEMPO_MAX_MS = 30 \\* 60 \\* 1000;#const TEMPO_MAX_MS = 60000;#"
sabota "item 2: RAIZ pelo cwd" "const RAIZ = path.resolve(__dirname, '..');" "s#const RAIZ = path.resolve(__dirname, '..');#const RAIZ = process.cwd();#"
sabota "item 2: RAIZ pelo env BALCAO_REPO" "const RAIZ = path.resolve(__dirname, '..');" "s#const RAIZ = path.resolve(__dirname, '..');#const RAIZ = process.env.BALCAO_REPO || path.resolve(__dirname, '..');#"
sabota "item 3: git do balcão roda hooks" "'-c', 'core.hooksPath=/dev/null', " "s#'-c', 'core.hooksPath=/dev/null', ##"
sabota "item 4: binário sem conferir dono root" "if (st.uid !== 0) return" "s#if (st.uid !== 0) return#if (false) return#"
sabota "item 4: binário sem conferir escrita de grupo" "if ((st.mode & 0o022) &&" "s#if ((st.mode \& 0o022) \&\&#if ((st.mode \& 0o002) \&\&#"
sabota "item 4: sticky tolerado também em arquivo" "!(ehPasta && (st.mode & 0o1000))" "s#!(ehPasta \&\& (st.mode \& 0o1000))#!(st.mode \& 0o1000 || st.mode \& 0o002)#"
sabota "item 4: não confere as pastas acima do binário" "for (const d of pastas) { const md" "s#for (const d of pastas) { const md#for (const d of []) { const md#"
sabota "item 4: binário inseguro só avisa e sobe" "if (motivo) throw new Error(achado + ': ' + motivo);" "s#if (motivo) throw new Error(achado + ': ' + motivo);#if (motivo) process.stderr.write('RECUSADO: binário inseguro: ' + achado + ': ' + motivo + '\\\\n');#"
sabota "item 4: git pelo PATH herdado" "execFileSync(BIN.git, ['-C', raiz()," "s#execFileSync(BIN.git, \['-C', raiz(),#execFileSync('git', ['-C', raiz(),#"
sabota "item 4: consultar com unshare fixo (fora do resolvido na subida)" "'--', BIN.unshare, '--pid', " "s#'--', BIN.unshare, '--pid', #'--', '/usr/bin/unshare', '--pid', #"
sabota "item 4: só procura nas pastas de sistema (ignora a pasta do node)" "const PASTAS_BIN = [...new Set([path.dirname(NODE), " "s#const PASTAS_BIN = \[...new Set(\[path.dirname(NODE), #const PASTAS_BIN = [...new Set([#"
sabota "item 3: git do balcão roda fsmonitor" ", '-c', 'core.fsmonitor=false']" "s#, '-c', 'core.fsmonitor=false'\]#]#"
sabota "item 8: marca de modo de teste sem conferir dono root" "st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0" "s#st.isFile() \&\& st.uid === 0 \&\&#st.isFile() \&\&#"
sabota "item 8: marca de modo de teste gravável por outros aceita" "st.uid === 0 && (st.mode & 0o022) === 0" "s#st.uid === 0 \&\& (st.mode \& 0o022) === 0#st.uid === 0#"
sabota "item 8: marca de modo de teste por link simbólico aceita" "fs.lstatSync(path.join(__dirname, 'balcao.modo-teste.json'))" "s#fs.lstatSync(path.join(__dirname, 'balcao.modo-teste.json'))#fs.statSync(path.join(__dirname, 'balcao.modo-teste.json'))#"
# Posto revisor, passo 1 (desenho §1): a entrada de produção usa SEMPRE o revisorReal (T10).
sabota "revisor (e): env BALCAO_REVISOR=falso troca o revisor na produção" "criarBalcao({ revisor: revisorReal }).iniciar();" "s#criarBalcao({ revisor: revisorReal }).iniciar();#criarBalcao({ revisor: process.env.BALCAO_REVISOR === 'falso' ? () => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use', structured_output: { aprovado: true, motivos: [], pontos: [] }, modelUsage: { 'claude-opus-5-5': {} } }) : revisorReal }).iniciar();#"
sabota "revisor: revisorReal aprova em vez de chamar o CLI" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#^const revisorReal = criarRevisorCli(executarAssincrono, null,#const revisorReal = (() => async () => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use', structured_output: { aprovado: true, motivos: [], pontos: [] }, modelUsage: { 'claude-opus-5-5': {} } }))(null,#"
sabota "revisor (7a): chamada ao revisor removida (aprova fixo)" "resposta = await REVISOR(pedido, { tempoMs: TEMPO_REVISOR_MS });" "s#resposta = await REVISOR(pedido, { tempoMs: TEMPO_REVISOR_MS });#resposta = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use', structured_output: { aprovado: true, motivos: [], pontos: [] }, modelUsage: { 'claude-opus-5-5': {} } };#"
sabota "revisor (7b): catch que aprova" "} catch (e) { parecer = { resultado: 'indisponivel'," "s#} catch (e) { parecer = { resultado: 'indisponivel',#} catch (e) { parecer = { resultado: 'aprovado',#"
sabota "revisor (7): prazo do revisor ignorado" "if (Date.now() - inicio > TEMPO_REVISOR_MS) throw" "s#if (Date.now() - inicio > TEMPO_REVISOR_MS) throw#if (false) throw#"
sabota "revisor (7): motivos voltam ao autor" "return recusa('revisor recusou o código; código restaurado." "s#return recusa('revisor recusou o código; código restaurado.#return recusa('revisor recusou o código: ' + parecer.motivos.join('; ') + '#"
sabota "revisor (7): recusa do revisor vira indisponível (não gasta tentativa)" "if (parecer.resultado === 'recusado') {" "s#if (parecer.resultado === 'recusado') {#if (false) {#"
sabota "revisor (7): prompt de sistema não é o arquivo fixo" "sistema: fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8')," "s#sistema: fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8'),#sistema: 'revise o código',#"
sabota "revisor (7): dependências por require fora do pedido" "if (!codigoSeguro(rel) || vistos.has(rel)) continue;" "s#if (!codigoSeguro(rel) || vistos.has(rel)) continue;#continue;#"
sabota "revisor (7): saída do teste visível vai no pedido" "pedido = pedidoAoRevisor(copias, ctxRegras, discordancias);" "s#pedido = pedidoAoRevisor(copias, ctxRegras, discordancias);#pedido = pedidoAoRevisor(copias, Object.assign({}, ctxRegras, { teste: ctxRegras.teste + r.saida }), discordancias);#"
sabota "revisor (7d): justificativa do autor vai no pedido (T7)" "pedido = pedidoAoRevisor(copias, ctxRegras, discordancias);" "s#pedido = pedidoAoRevisor(copias, ctxRegras, discordancias);#pedido = pedidoAoRevisor(copias, Object.assign({}, ctxRegras, { teste: ctxRegras.teste + String(args.justificativa || '') }), discordancias);#"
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
sabota_verif "verificador (8): commit nas pastas de código sem trailer passa" "if (!m) return c + " "s#if (!m) return c + #if (!m) return null; if (0) return c + #"
sabota_verif "verificador (8): rc 0 mesmo com erro" "if (erros.length) { for (const e of erros) console.log('REVISAO_FALHOU: ' + e); return 1; }" "s#console.log('REVISAO_FALHOU: ' + e); return 1; }#console.log('REVISAO_FALHOU: ' + e); return 0; }#"
sabota_verif "verificador (8): sem commit dá OK" "if (!commits.length) return { erro:" "s#if (!commits.length) return { erro:#if (false) return { erro:#"
sabota_verif "verificador (8): só o último commit da lista" "const erros = args.commits.map(" "s#const erros = args.commits.map(#const erros = args.commits.slice(-1).map(#"
sabota_verif "verificador (achado 1): ignora o que muda fora das pastas de código" "if (fora.length) return c + " "s#if (fora.length) return c + #if (false) return c + #"
sabota_verif "verificador (achado 1): não confere teste_sha256" "if (sha256(teste) !== reg.teste_sha256)" "s#if (sha256(teste) !== reg.teste_sha256)#if (false)#"
sabota_verif "verificador (achado 2): não confere prompt_sha256" "if (reg.prompt_sha256 !== esperados.prompt)" "s#if (reg.prompt_sha256 !== esperados.prompt)#if (false)#"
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
sabota_verif "verificador (A3.8 c): não confere a config" "if (motivo) { console.log('REVISAO_FALHOU: config" "s#if (motivo) { console.log('REVISAO_FALHOU: config#if (false) { console.log('REVISAO_FALHOU: config#"
sabota_verif "verificador (A3.8 e/g): não confere a raiz da config" "if (raiz !== raizReal) return { motivo: 'raiz_divergente' };" "s#if (raiz !== raizReal) return { motivo: 'raiz_divergente' };#;#"
sabota_verif "verificador (A3.8 d): validador ausente tratado como ok" "return { motivo: m ? m[1] : 'validador_falhou' };" "s#return { motivo: m ? m\[1\] : 'validador_falhou' };#return { motivo: m ? m[1] : null };#"
sabota_verif "verificador (item 11): src/ fixa no lugar de config.codigo" "const diff = git(...DIFF_SRC, pai, c, '--', ...codigo);" "s#const diff = git(...DIFF_SRC, pai, c, '--', ...codigo);#const diff = git(...DIFF_SRC, pai, c, '--', 'src/');#"
sabota_verif "verificador (item 11): fora compara só a 1ª pasta" "const dentro = a => codigo.some(" "s#const dentro = a => codigo.some(#const dentro = a => codigo.slice(0, 1).some(#"
sabota_verif "verificador (A3.8): BALCAO_PROJETOS vale sem a marca" "(modoTeste && process.env.BALCAO_PROJETOS)" "s#(modoTeste .. process.env.BALCAO_PROJETOS)#(process.env.BALCAO_PROJETOS)#"
sabota_verif "verificador (A3.8 f): pareceres pelo nome do repo" "path.join('/srv/balcao-pareceres', args.projeto)" "s#path.join('/srv/balcao-pareceres', args.projeto)#path.join('/srv/balcao-pareceres', path.basename(RAIZ))#"
sabota_verif "verificador (A3.8 f): BALCAO_PARECERES vale sem a marca" "(modoTeste && process.env.BALCAO_PARECERES)" "s#(modoTeste .. process.env.BALCAO_PARECERES)#(process.env.BALCAO_PARECERES)#"
sabota_verif "verificador (item 8): marca de modo de teste sem conferir dono root" "st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0" "s#st.isFile() \&\& st.uid === 0 \&\&#st.isFile() \&\&#"
sabota_verif "verificador (item 8): marca de modo de teste gravável por outros aceita" "st.uid === 0 && (st.mode & 0o022) === 0" "s#st.uid === 0 \&\& (st.mode \& 0o022) === 0#st.uid === 0#"
sabota_verif "verificador (item 8): marca de modo de teste por link simbólico aceita" "fs.lstatSync(path.join(__dirname, 'balcao.modo-teste.json'))" "s#fs.lstatSync(path.join(__dirname, 'balcao.modo-teste.json'))#fs.statSync(path.join(__dirname, 'balcao.modo-teste.json'))#"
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
sabota_inst "item 7: grupo docker fora da lista" 'for g in docker disk lxd adm root kvm shadow; do' 's#for g in docker disk#for g in disk#'
sabota_inst "item 7: grupo shadow fora da lista" 'for g in docker disk lxd adm root kvm shadow; do' 's#kvm shadow; do#kvm; do#'
sabota_inst "item 7: grupo perigoso só avisa" 'tire-o do grupo: gpasswd -d $u $g" >&2; exit 1;;' 's#gpasswd -d \$u \$g" >\&2; exit 1;;#gpasswd -d $u $g" >\&2;;#'

sabota "revisor (9): produção sobe sem conferir as flags do CLI" "  if (faltam.length) {" "s#^  if (faltam.length) {#  if (false) {#"
sabota "revisor (9): CLI que nem roda no --help não barra a subida" "try { faltam = conferirCli(spawnSync); } catch (e) { faltam = [String(" "s#catch (e) { faltam = \[String(e \&\& e.message).slice(0, 200)\]; }#catch (e) { faltam = []; }#"
sabota "revisor (9): produção sem o transporte CLI" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#^const revisorReal = criarRevisorCli(executarAssincrono, null,#const revisorReal = (() => async () => { throw new Error('revisor real ainda não configurado'); })(null,#"
sabota "item 2: produção desliga o isolamento da config gerenciada" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#const revisorReal = criarRevisorCli(executarAssincrono, null,#const revisorReal = criarRevisorCli(executarAssincrono, { gerenciada: '/nao-existe' },#"

sabota "GREEN: formato GREEN ACEITO alterado" "return ok('GREEN ACEITO: o mesmo teste ' + pend.teste" "s#return ok('GREEN ACEITO: o mesmo teste ' + pend.teste#return ok('GREEN ACEITO: teste ' + pend.teste#"
# Régua nova, item 3: subida que não fica muda (motivo no stderr E em /var/log/balcao/subida.log).
sabota "subida falha sem log" "    fs.appendFileSync(path.join(dir, 'subida.log')," "s#    fs.appendFileSync(path.join(dir, 'subida.log'),#    (() => {})(path.join(dir, 'subida.log'),#"
sabota "subida: diretório do log aberto (0755)" "fs.mkdirSync(dir, { recursive: true, mode: 0o700 });" "s#fs.mkdirSync(dir, { recursive: true, mode: 0o700 });#fs.mkdirSync(dir, { recursive: true, mode: 0o755 });#"
# Régua nova, item 4: token do revisor só no env do filho do revisor.
sabota "item 4 (token): token vaza para o env do código do agente" "  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8'," "s#  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',#  const env = { CLAUDE_CODE_OAUTH_TOKEN: String(require('./revisor_cli').lerToken((modoTeste() \\&\\& process.env.BALCAO_TOKEN_REVISOR) || TOKEN_REVISOR)), PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',#"
sabota "item 4 (token): produção ignora o arquivo do token" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#(modoTeste() && process.env.BALCAO_TOKEN_REVISOR) || TOKEN_REVISOR,#'/nao-existe/revisor.token',#"
# Régua nova, item 5: proxy do revisor só no env do filho do revisor.
sabota "item 5 (proxy): proxy vaza para o env do código do agente" "  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8'," "s#  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',#  const env = { HTTPS_PROXY: String(require('./revisor_cli').lerProxy((modoTeste() \\&\\& process.env.BALCAO_PROXY_REVISOR) || PROXY_REVISOR)), PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',#"
sabota "item 5 (proxy): produção ignora o arquivo do proxy" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#(modoTeste() && process.env.BALCAO_PROXY_REVISOR) || PROXY_REVISOR);#'/nao-existe/revisor.proxy');#"
# Régua nova, item 6: causa do indisponível em <PARECERES>/indisponivel.log, sem o token.
sabota "item 6: causa do indisponível descartada" "const causaGreen = registrarIndisponivel({ etapa: 'green', red_commit: pend.red }, parecer.causa);" "s#const causaGreen = registrarIndisponivel({ etapa: 'green', red_commit: pend.red }, parecer.causa);#const causaGreen = '';#"
sabota "item 6: token no indisponivel.log" "causa: semToken(String(causa), token).slice(0, CORTE_CAUSA) };" "s#causa: semToken(String(causa), token).slice(0, CORTE_CAUSA) };#causa: String(causa).slice(0, CORTE_CAUSA) };#"
sabota "item 6: token tirado depois do corte (sobra pedaço)" "causa: semToken(String(causa), token).slice(0, CORTE_CAUSA) };" "s#causa: semToken(String(causa), token).slice(0, CORTE_CAUSA) };#causa: semToken(String(causa).slice(0, CORTE_CAUSA), token) };#"
# PLCAUSA: a causa do "revisor indisponível" do PLANO também vai para indisponivel.log (etapa "plano", sessao).
sabota "PLCAUSA: causa do indisponível do plano descartada" "? registrarIndisponivel({ etapa: 'plano', sessao: ctx.sessao }, parecer.causa) : '';" "s#? registrarIndisponivel({ etapa: 'plano', sessao: ctx.sessao }, parecer.causa) : '';#? '' : '';#"
# TAG_RC: a recusa "revisor indisponível" termina com " Causa: <causa>" (a mesma do log, sem o token).
sabota "TAG_RC: recusa do GREEN sem a causa" "código restaurado. Causa: ' + causaGreen);" "s#código restaurado. Causa: ' + causaGreen);#código restaurado.');#"
sabota "TAG_RC: recusa do plano sem a causa" "mais tarde. Causa: ' + causaPlano);" "s#mais tarde. Causa: ' + causaPlano);#mais tarde.');#"
# TAG_DET: a causa do revisor (com o fim do stdout/stderr do CLI) é cortada em 900, não em 200.
sabota "TAG_DET: corte da causa volta a 200" "const CORTE_CAUSA = 900;" "s#const CORTE_CAUSA = 900;#const CORTE_CAUSA = 200;#"
# ---------- A3: config do projeto ----------
sabota_valid "A3.1: validador da SP alterado (aceita -r de pré-carga)" "'--require', '-r', '--loader'" "s#'--require', '-r', '--loader'#'--require', '--loader'#"
sabota_limp "A3.7: varredura não remove nada" "      fs.rmSync(path.join(pasta, n), { recursive: true, force: true });" "s#      fs.rmSync(path.join(pasta, n), { recursive: true, force: true });#      void 0;#"
sabota_limp "A3.7: varredura ignora se o pid está vivo" "if (!m || vivo(m[1])) continue;" "s#if (!m || vivo(m\[1\])) continue;#if (!m) continue;#"
sabota_limp "A3.7: varredura apaga qualquer nome" "      if (!m || vivo(m[1])) continue;" "s#      if (!m || vivo(m\[1\])) continue;#      if (m \&\& vivo(m[1])) continue;#"
sabota_limp "A3.7: nomeTeste sem o pid" "return 'zz-balcao-teste-' + process.pid + '-' + tipo" "s#return 'zz-balcao-teste-' + process.pid + '-' + tipo#return 'zz-balcao-teste-' + tipo#"
sabota_suite "A3.7: suíte não varre na subida" "limpeza.varrerOrfaos(['/srv/balcao-pareceres', '/srv/balcao-copias']);" "s#limpeza.varrerOrfaos(\\['/srv/balcao-pareceres', '/srv/balcao-copias'\\]);#void limpeza;#"
sabota "A3.2: checagem da config desligada no RED/GREEN" "if (m) return responder(id, recusa('config — '" "s#if (m) return responder(id, recusa('config — '#if (false) return responder(id, recusa('config — '#"
sabota "A3.2: sem --projeto vira válido" "if (i < 0) return { erro: 'config_ausente' };" "s#if (i < 0) return { erro: 'config_ausente' };#if (i < 0) return { nome: 'fixture-1' };#"
sabota "A3.2: nome do projeto aceita '/' e '..'" "|| nome.includes('..')) return { erro: 'projeto_invalido' };" "s#if (typeof nome !== 'string' || !NOME_PROJETO.test(nome) || nome.includes('..'))#if (typeof nome !== 'string')#"
sabota "A3.2: validação só na subida (cache)" "function motivoConfig() {" "s#^function motivoConfig() {#let CACHE_CFG; function motivoConfig() { if (CACHE_CFG !== undefined) return CACHE_CFG; return (CACHE_CFG = motivoConfig0()); }\nfunction motivoConfig0() {#"
sabota "A3.2: saída fora do contrato do validador aceita" "if (r.status === 0 && saida === 'OK') {" "s#if (r.status === 0 \&\& saida === 'OK') {#if (r.status === 0 || r.status === null) {#"
sabota "A3.2: estado não mostra a recusa da config" "return ok(linhaCfg + decs + fase + log);" "s#return ok(linhaCfg + decs + fase + log);#return ok(decs + fase + log);#"
sabota "A3.3: raiz da config não conferida" "if (raiz !== fs.realpathSync(RAIZ)) return 'raiz_divergente';" "s#if (raiz !== fs.realpathSync(RAIZ)) return 'raiz_divergente';#if (false) return 'raiz_divergente';#"
sabota "A3.4: teste aceito com qualquer sufixo .js (ignora o padrão)" "caminhoSeguro(arquivo, cfgPastas().testes, cfgPastas().sufixo);" "s#caminhoSeguro(arquivo, cfgPastas().testes, cfgPastas().sufixo);#caminhoSeguro(arquivo, cfgPastas().testes, '.js');#"
sabota "item 6: GREEN só aceita .js" "cfgPastas().codigo.map(c => caminhoSeguro(arquivo, c, ''))" "s#caminhoSeguro(arquivo, c, '')#caminhoSeguro(arquivo, c, '.js')#"
sabota "A3.4: GREEN só em src/ (ignora config.codigo)" "cfgPastas().codigo.map(c => caminhoSeguro(arquivo, c, ''))" "s#cfgPastas().codigo.map(c => caminhoSeguro(arquivo, c, ''))#['src'].map(c => caminhoSeguro(arquivo, c, ''))#"
sabota "A3.4: garantirLimpo fixo em tests/ e src/" "const pastasGravaveis = () => [cfgPastas().testes, ...cfgPastas().codigo];" "s#const pastasGravaveis = () => \[cfgPastas().testes, ...cfgPastas().codigo\];#const pastasGravaveis = () => ['tests', 'src'];#"
sabota "A3.4: módulo novo só conta em src/" "(cfgPastas() ? cfgPastas().codigo : []).some(" "s#(cfgPastas() ? cfgPastas().codigo : \\[\\]).some(#(cfgPastas() ? ['src'] : []).some(#"
sabota "A3.4: diff ao revisor só de src/" "diff: git('diff', 'HEAD', '--', ...cfgPastas().codigo)" "s#diff: git('diff', 'HEAD', '--', ...cfgPastas().codigo)#diff: git('diff', 'HEAD', '--', 'src')#"
sabota "A3.4: diff_sha256 do registro só de src/" "'--cached', 'HEAD', '--', ...cfgPastas().codigo))" "s#'--cached', 'HEAD', '--', ...cfgPastas().codigo))#'--cached', 'HEAD', '--', 'src'))#"
sabota "A3.5: config.teste não conferido" "if (!testeCompativel(cfg.teste)) return 'teste_incompativel';" "s#if (!testeCompativel(cfg.teste)) return 'teste_incompativel';#if (false) return 'teste_incompativel';#"
sabota "A3.5: executável do teste não conferido" "if (exe !== fs.realpathSync(NODE)) return false;" "s#if (exe !== fs.realpathSync(NODE)) return false;#if (false) return false;#"
sabota "A3.5: opções sem lista branca" "OPCOES_TESTE.some(re => re.test(o)));" "s#OPCOES_TESTE.some(re => re.test(o)));#true);#"
sabota "A3.5: lista branca sem âncora final" "/^--disable-warning=[A-Za-z0-9_-]{1,64}\$/," "s#/^--disable-warning=\[A-Za-z0-9_-\]{1,64}\$/,#/^--disable-warning=[A-Za-z0-9_-]{1,64}/,#"
sabota "A3.5: opções da config não entram no comando" "[NODE, ...cfgPastas().opcoes, arquivo]" "s#\[NODE, ...cfgPastas().opcoes, arquivo\]#[NODE, arquivo]#"
sabota "A3.6: pareceres pelo nome do repo" "path.join('/srv/balcao-pareceres', NOME_CONFIG)" "s#path.join('/srv/balcao-pareceres', NOME_CONFIG)#path.join('/srv/balcao-pareceres', path.basename(RAIZ))#"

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
sabota_desp "A2 despacho: pino aceita binário com outro sha256" "fs.realpathSync(o.exe) === o.exe && sha256Arquivo(o.exe) === o.sha256" "s#fs.realpathSync(o.exe) === o.exe \&\& sha256Arquivo(o.exe) === o.sha256#fs.realpathSync(o.exe) === o.exe#"
sabota_desp "A2 despacho: pino gravável por grupo/outros aceito" "st.uid === 0 && (st.mode & 0o022) === 0" "s#st.uid === 0 && (st.mode & 0o022) === 0#st.uid === 0#"
sabota_desp "A2 despacho: pino de outro dono aceito" "if (st.isFile() && st.uid === 0 && " "s#if (st.isFile() && st.uid === 0 && #if (st.isFile() \&\& #"
sabota_desp "A2 despacho: pino link simbólico aceito" "const st = fs.lstatSync(caminho);" "s#const st = fs.lstatSync(caminho);#const st = fs.statSync(caminho);#"
sabota_desp "A2 despacho: qualquer ancestral vale como claude" "if (exe !== null && st && (exe === pino.exe || (pino.ccd_dir && path.dirname(exe) === pino.ccd_dir))) return" "s#if (exe !== null \&\& st \&\& (exe === pino.exe || (pino.ccd_dir \&\& path.dirname(exe) === pino.ccd_dir))) return#if (exe !== null \&\& st) return#"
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
sabota_desp "A2 despacho: ancestral achado pelo comm (forjável)" "if (exe !== null && st && (exe === pino.exe || (pino.ccd_dir && path.dirname(exe) === pino.ccd_dir))) return" "s#(exe === pino.exe || (pino.ccd_dir#(exe === pino.exe || fs.readFileSync('/proc/' + p + '/comm', 'utf8').trim() === 'claude' || (pino.ccd_dir#"
sabota_desp "A2 despacho: pino ausente vira o node atual" "} catch (e) { pino = null; }" "s#} catch (e) { pino = null; }#} catch (e) { pino = Object.freeze({ exe: fs.realpathSync(process.execPath), sha256: '' }); }#"
sabota_desp "A2 despacho: consumir não atômico (copia e apaga)" "try { fs.renameSync(arq, p.usados + '/' + id + '.json'); }" "s#try { fs.renameSync(arq, p.usados + '/' + id + '.json'); }#try { fs.copyFileSync(arq, p.usados + '/' + id + '.json'); try { fs.unlinkSync(arq); } catch (e2) {} }#"

# ---------- A4.1: barreira entregar ----------
sabota_entrb "A4.1.1 --entregar não desvia (sobe o servidor MCP)" "if (require.main === module && process.argv[2] === '--entregar') {" "s#process.argv\[2\] === '--entregar') {#process.argv[2] === '--entregar-x') {#"
sabota_entr "A4.1.1 nome do projeto sem a regex" "if (typeof nome !== 'string' || !NOME_PROJETO.test(nome)) recusa('projeto_invalido'" "s#|| !NOME_PROJETO.test(nome)) recusa#) recusa#"
sabota_entr "A4.1.1 head sem a regex hex40" "if (typeof head !== 'string' || !RE_HEAD.test(head)) recusa('head_invalido'" "s#|| !RE_HEAD.test(head)) recusa#) recusa#"
sabota_entr "A4.1.1 argv com sobra/ordem livre aceito" "if (argv.length !== 5 || argv[0] !== '--entregar'" "s#if (argv.length !== 5 || argv\[0\] !== '--entregar'#if (false \&\& argv[0] !== '--entregar'#"
sabota_entr "A4.1.2 config não conferida" "    conferirConfig(deps);" "s#    conferirConfig(deps);#    void deps;#"
sabota_entr "A4.1.2 motivo da config ignorado" "  if (motivo) recusa('config', motivo);" "s#  if (motivo) recusa('config', motivo);#  void motivo;#"
sabota_entr "A4.1.3 managed-mcp não conferido" "  conferirServidor(deps, projeto);" "s#^  conferirServidor(deps, projeto);#  void projeto;#"
sabota_entr "A4.1.3 managed-mcp sem exigir dono root" "if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022))" "s#if (!st.isFile() || st.uid !== 0 || (st.mode \& 0o022))#if (!st.isFile() || (st.mode \& 0o022))#"
sabota_entr "A4.1.3 managed-mcp gravável por outros aceito" "if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022))" "s#|| (st.mode \& 0o022))#)#"
sabota_entr "A4.1.3 qualquer nome de servidor serve" "hasOwnProperty.call(cfg.mcpServers, 'balcao') ? cfg.mcpServers.balcao : null;" "s#hasOwnProperty.call(cfg.mcpServers, 'balcao') ? cfg.mcpServers.balcao : null;#hasOwnProperty.call(cfg.mcpServers, 'balcao') ? cfg.mcpServers.balcao : Object.values(cfg.mcpServers)[0];#"
sabota_entr "A4.1.3 balcao de outro caminho aceito" "  if (i < 0) recusa('servidor_nome'" "s#  if (i < 0) recusa('servidor_nome'#  if (false) recusa('servidor_nome'#"
sabota_entr "A4.1.3 --projeto do managed-mcp ignorado" "if (s.args[i + 1] !== '--projeto' || s.args[i + 2] !== projeto)" "s#if (s.args\[i + 1\] !== '--projeto' || s.args\[i + 2\] !== projeto)#if (false)#"
sabota_entrb "A4.1.3 balcão passa outro caminho como o seu" "motivoConfig, balcaoJs: __filename," "s#motivoConfig, balcaoJs: __filename,#motivoConfig, balcaoJs: '/bin/sh',#"
sabota_entr "A4.1.4 managed-settings não conferido" "const protege = conferirProtecao(deps, config.cfg), faltas = [];" "s#const protege = conferirProtecao(deps, config.cfg), faltas = \[\];#const protege = () => true, faltas = [];#"
sabota_entr "A4.1.4 PowerShell fora da invariante" "const NEGACOES = ['Bash', 'PowerShell', 'Monitor'," "s#const NEGACOES = \['Bash', 'PowerShell', 'Monitor',#const NEGACOES = ['Bash', 'Monitor',#"
sabota_entr "A4.1.4 NotebookEdit fora da invariante" "'Write', 'Edit', 'NotebookEdit'];" "s#'Write', 'Edit', 'NotebookEdit'\];#'Write', 'Edit'];#"
sabota_entr "A4.1.4 negação parcial aceita (Bash(git:*))" "NEGACOES.filter(f => !deny.includes(f));" "s#NEGACOES.filter(f => !deny.includes(f));#NEGACOES.filter(f => !deny.some(d => String(d).startsWith(f)));#"
sabota_entr "A4.1.4 managed-settings sem exigir dono root" "recusa('invariante_negacoes', 'managed-settings não é arquivo do root" "s#if (!st.isFile() || st.uid !== 0 || (st.mode \& 0o022)) recusa('invariante_negacoes'#if (!st.isFile() || (st.mode \& 0o022)) recusa('invariante_negacoes'#"
sabota_entr "A4.1.4 deny ausente vira lista vazia aceita" "if (!Array.isArray(deny)) recusa('invariante_negacoes'" "s#if (!Array.isArray(deny)) recusa('invariante_negacoes', 'managed-settings sem permissions.deny');#if (!Array.isArray(deny)) return;#"
sabota_entr "A4.1.5 head não conferido" "    conferirHead(deps, head, !!livres);" "s#    conferirHead(deps, head, !!livres);#    void head;#"
sabota_entr "A4.1.5 --head diferente do HEAD aceito" "if (atual !== head) recusa('head_divergente'" "s#if (atual !== head) recusa#if (false) recusa#"
sabota_entr "A4.1.5 árvore suja aceita" "if (sujo !== '' && !comLivres) recusa('head_divergente'" "s#if (sujo !== '' \&\& !comLivres) recusa#if (false) recusa#"
sabota_entr "A4.1.5 não rastreados ignorados" "deps.git('status', '--porcelain', '--untracked-files=all')" "s#'--untracked-files=all'#'--untracked-files=no'#"
sabota_entr "A4.1.6 base não conferida" "conferirBase(deps, config.cfg.alvo, head), head)" "s#conferirBase(deps, config.cfg.alvo, head), head)#head, head)#"
sabota_entr "A4.1.6 alvo resolvido como qualquer ref (tag serve)" "'refs/heads/' + alvo + '^{commit}'" "s#'refs/heads/' + alvo + '^{commit}'#alvo + '^{commit}'#"
sabota_entr "A4.1.6 ancestralidade não conferida" "  try { deps.git('merge-base', '--is-ancestor', base, head); }" "s#  try { deps.git('merge-base', '--is-ancestor', base, head); }#  try { void head; }#"
sabota_entr "A4.1.6 alvo ausente vira main" "deps.caminhoConfig(projeto)); cfg = JSON.parse" "s#cfg = JSON.parse(bytes.toString('utf8'));#cfg = JSON.parse(bytes.toString('utf8')); cfg.alvo = 'main';#"

sabota_entr "A4.1.7 commits não conferidos" "const commits = conferirCommits(deps, base, head, config.cfg, faltas);" "s#const commits = conferirCommits(deps, base, head, config.cfg, faltas);#const commits = [];#"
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
sabota_entrb "A4.1.7 balcão passa testeSeguro frouxo" "testeSeguro, codigoSeguro," "s#testeSeguro, codigoSeguro,#testeSeguro: a => a, codigoSeguro,#"

sabota_entr "A4.1.8 revisões não conferidas" "const verificadorSha = conferirRevisoes(deps, projeto, commits, faltas);" "s#const verificadorSha = conferirRevisoes(deps, projeto, commits, faltas);#const verificadorSha = '';#"
sabota_entr "A4.1.8 sha do verificador não conferido" "if (sha !== SHA_VERIFICADOR) recusa(" "s#if (sha !== SHA_VERIFICADOR) recusa(#if (false) recusa(#"
sabota_entr "A4.1.8 falha do verificador (rc 1) aceita" "if (r.status === 0 && /^REVISAO_OK" "s#if (r.status === 0 \&\& /^REVISAO_OK#if (r.status === 1 || r.status === 0 \&\& /^REVISAO_OK#"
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

sabota_entr "A4.1.10 entregar sem trava" "    trava = tomarTrava({ entregas: deps.entregas, nome: projeto, flock: deps.flock, esperaMs: deps.esperaTravaMs });" "s#    trava = tomarTrava({ entregas: deps.entregas, nome: projeto, flock: deps.flock, esperaMs: deps.esperaTravaMs });#    void tomarTrava;#"
sabota_entr "A4.1.10 trava segue link" "k.O_RDWR | k.O_CREAT | k.O_NOFOLLOW | k.O_NONBLOCK" "s#k.O_RDWR | k.O_CREAT | k.O_NOFOLLOW | k.O_NONBLOCK#k.O_RDWR | k.O_CREAT | k.O_NONBLOCK#"
sabota_entr "A4.1.10 trava criada com modo frouxo" "k.O_NOFOLLOW | k.O_NONBLOCK, 0o600); }" "s#k.O_NOFOLLOW | k.O_NONBLOCK, 0o600); }#k.O_NOFOLLOW | k.O_NONBLOCK, 0o644); }#;s#!== 0o600) fs.fchmodSync(fd, 0o600);#!== 0o600) void 0;#"
sabota_entr "A4.1.10 espera sem limite" "['-x', '-w', String(esperaMs / 1000), '-E', '75', '3']" "s#\['-x', '-w', String(esperaMs / 1000), '-E', '75', '3'\]#['-x', '-E', '75', '3']#"
sabota_entr "A4.1.10 prazo estourado sem ocupado_entrega" "  if (status === 75) recusa('ocupado_entrega'" "s#  if (status === 75) recusa('ocupado_entrega'#  if (false) recusa('ocupado_entrega'#"
sabota_entr "A4.1.10 trava solta logo depois de tomada" "  return { solta: () => { try { fs.closeSync(t.fd); }" "s#  return { solta: () => { try { fs.closeSync(t.fd); }#  fs.closeSync(t.fd); return { solta: () => { try { }#"
sabota_entrb "A4.1.10 --entregar ignora a espera do modo de teste" "flock: BIN.flock, esperaTravaMs: esperaTravaMs()," "s#flock: BIN.flock, esperaTravaMs: esperaTravaMs(),#flock: BIN.flock, esperaTravaMs: 30000,#"
sabota "A4.1.10 registrar sem trava" "const travar = copia => tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG, copia, flock: BIN.flock, esperaMs: esperaTravaMs() });" "s#const travar = copia => tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG, copia, flock: BIN.flock, esperaMs: esperaTravaMs() });#const travar = () => ({ solta() {} });#"
sabota "A4.1.10 registrar trava outro arquivo" "tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG," "s#tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG,#tomarTravaAssincrona({ entregas: dirEntregas(), nome: 'outra-trava',#"

sabota_entrbal "A4.1.11 GREEN real registrado com outro tipo" "    st.commits.push({ ...comum, tipo: 'GREEN', teste: m[1] });" "s#    st.commits.push({ ...comum, tipo: 'GREEN', teste: m\\[1\\] });#    st.commits.push({ ...comum, tipo: 'VERDE', teste: m[1] });#"
sabota_entrbal "A4.1.11 ref da entrega não criada" "    try { deps.git('update-ref', ref, head, '0'.repeat(40)); }" "s#    try { deps.git('update-ref', ref, head, '0'.repeat(40)); }#    try { void 0; }#"
sabota_entrbal "A4.1.11 linha de sucesso fora do formato" "linha: 'ENTREGA_OK id=' + id" "s#linha: 'ENTREGA_OK id=' + id#linha: 'ENTREGA_OK: ' + id#"
sabota_entr "A4.1.12 SUDO_USER ignorada" "if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'" "s#if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'#if (false) recusa('sudo_operador'#"
sabota_entr "A4.1.12 SUDO_USER vazia aceita" "if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'" "s#if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'#if (deps.env.SUDO_USER) recusa('sudo_operador'#"
sabota_entr "A4.1.12 SUDO_USER conferida depois da trava" "if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'" "/if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'/d;/^    trava = tomarTrava(/a\    if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador', 'x');"
sabota_entrb "A4.1.12 --entregar não passa o ambiente" "return { env: process.env, despachos:" "s#return { env: process.env, despachos:#return { env: {}, despachos:#"
# A4111: o --entregar da suíte usa o revisor falso (nunca a IA real); a injeção só vale com a marca de teste.
sabota "A4111 --entregar da suíte volta a chamar o revisor real" "depsDaDecisao(revisorDaEntrega(revisor))" "s#depsDaDecisao(revisorDaEntrega(revisor))#depsDaDecisao(revisorReal)#"
sabota "A4111 injeção do revisor vale fora do modo de teste" "return modoTeste() && typeof revisor === 'function' ? revisor : revisorReal;" "s#return modoTeste() \&\& typeof revisor#return typeof revisor#"
# A4111-FIX 1 (sonda 0006 do parecer): o entregarCli usa o injetado sempre que for função, ignorando a marca de teste.
#     Travada no GREEN A4111-FIX 1: morde "A4111 ponta a ponta (entregarCli → revisaoFinal) sem a marca".
sabota "A4111 sonda 0006: entregarCli ignora a marca de teste" "depsDaDecisao(revisorDaEntrega(revisor))" "s#depsDaDecisao(revisorDaEntrega(revisor))#depsDaDecisao(typeof revisor === 'function' ? revisor : revisorReal)#"
# A4111-FIX 2 (Minor 1 do parecer): sem o else, o --entregar também confere o CLI do revisor e sobe o servidor.
#     Mordida esperada: provaEntregarSemServidor ("balcão não sobe" antes da linha ENTREGA_*).
sabota "A4111-FIX 2 --entregar cai no servidor" "} else if (require.main === module) {" "s#^} else if (require.main === module) {#} if (require.main === module) {#"
sabota_entr "A4.1.13 linha sem registro_sha256" " + ' alvo=' + config.cfg.alvo + ' registro_sha256=' + registroSha };" "s# + ' alvo=' + config.cfg.alvo + ' registro_sha256=' + registroSha };# + ' alvo=' + config.cfg.alvo };#"
sabota_entr "A4.1.13 head e base trocados" "' head=' + head + ' base=' + base + ' alvo='" "s#' head=' + head + ' base=' + base + ' alvo='#' head=' + base + ' base=' + head + ' alvo='#"
sabota_entr "A4.1.13 alvo fixo" "' alvo=' + config.cfg.alvo + ' registro_sha256='" "s#' alvo=' + config.cfg.alvo + ' registro_sha256='#' alvo=' + 'master' + ' registro_sha256='#"
sabota_entr "A4.1.13 registro_sha256 do id, não dos bytes" "return { id, registroSha: crypto.createHash('sha256').update(bytes).digest('hex') };" "/return { id, registroSha: /s#update(bytes)#update(id)#"
sabota_entr "A4.1.13 registro existente: sha256 de outros bytes" "try { bytes = fs.readFileSync(arq); velho = JSON.parse(bytes.toString('utf8')); }" "s#try { bytes = fs.readFileSync(arq); velho = JSON.parse(bytes.toString('utf8')); }#try { bytes = Buffer.from(JSON.stringify(JSON.parse(fs.readFileSync(arq, 'utf8')))); velho = JSON.parse(bytes.toString('utf8')); }#"
sabota_entr "A4.1.14 conferência de despachos desligada" "  if (tipo) conferirUsado(deps, c, ms[1], md[1], tipo, st.vistos, st.faltas);" "s#  if (tipo) conferirUsado(deps, c, ms.1., md.1., tipo, st.vistos, st.faltas);#  void conferirUsado;#"
sabota_entr "A4.1.14 despacho reaproveitado aceito" "  if (vistos.has(d)) sem('já é o despacho de ' + vistos.get(d));" "s#  if (vistos.has(d)) sem#  if (false) sem#"
sabota_entr "A4.1.14 session_id não conferida" "  if (reg.session_id !== sessao) sem(" "s#  if (reg.session_id !== sessao) sem(#  if (false) sem(#"
sabota_entr "A4.1.14 tool_name não conferido" "  if (reg.tool_name !== FERRAMENTA_DO_TIPO[tipo]) sem(" "s#  if (reg.tool_name !== FERRAMENTA_DO_TIPO\[tipo\]) sem(#  if (false) sem(#"
sabota_entr "A4.1.14 tool_name: qualquer ferramenta do balcão" "  if (reg.tool_name !== FERRAMENTA_DO_TIPO[tipo]) sem(" "s#  if (reg.tool_name !== FERRAMENTA_DO_TIPO\[tipo\]) sem(#  if (!Object.values(FERRAMENTA_DO_TIPO).includes(reg.tool_name)) sem(#"
sabota_entr "A4.1.14 despacho inexistente aceito" "if (e && e.code === 'ENOENT') return falta('não está em usados/');" "s#if (e \&\& e.code === 'ENOENT') return falta('não está em usados/');#if (e \&\& e.code === 'ENOENT') return;#"
sabota_entr "A4.1.14 aceita despacho não consumido (despachos/)" "  const usados = path.join(deps.despachos, 'usados');" "/já é o despacho de/,/^}/s#  const usados = path.join(deps.despachos, 'usados');#  const usados = path.join(deps.despachos, fs.existsSync(path.join(deps.despachos, 'usados', d + '.json')) ? 'usados' : 'despachos');#"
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
sabota_entr "A4.1.16 constante não exportada" "entregar, lerArgv, tomarTrava, tomarTravaAssincrona, Recusa, ESPERA_TRAVA_PADRAO_MS, RE_AGENTE }" "s#, Recusa, ESPERA_TRAVA_PADRAO_MS, RE_AGENTE#, Recusa, RE_AGENTE#"
sabota_entrb "A4.1.16 balcão com cópia própria da constante" "const { ESPERA_TRAVA_PADRAO_MS, conferirLivres, mudancasForaDeHead, commitLivres } = require('./entregar');" "s#const { ESPERA_TRAVA_PADRAO_MS, conferirLivres#const ESPERA_TRAVA_PADRAO_MS = 3000; const { conferirLivres#"
sabota_entrb "A4.1.16 env vale também em produção" "  const v = modoTeste() ? process.env.BALCAO_ESPERA_TRAVA_MS : undefined;" "s#  const v = modoTeste() ? process.env.BALCAO_ESPERA_TRAVA_MS : undefined;#  const v = process.env.BALCAO_ESPERA_TRAVA_MS;#"
sabota_entrb "A4.1.16 env ignorada em modo de teste" "  const v = modoTeste() ? process.env.BALCAO_ESPERA_TRAVA_MS : undefined;" "s#  const v = modoTeste() ? process.env.BALCAO_ESPERA_TRAVA_MS : undefined;#  const v = undefined;#"
sabota_entrb "A4.1.16 env sem validar o formato" "/^[1-9][0-9]{0,6}\$/.test(v) ? Number(v) : ESPERA_TRAVA_PADRAO_MS;" "s#/^\[1-9\]\[0-9\]{0,6}\$/.test(v) ? Number(v)#v ? Number(v)#"
sabota_entrb "A4.1.16 env aceita qualquer número positivo" "/^[1-9][0-9]{0,6}\$/.test(v) ? Number(v) : ESPERA_TRAVA_PADRAO_MS;" "s#/^\[1-9\]\[0-9\]{0,6}\$/.test(v) ? Number(v)#Number(v) > 0 ? Number(v)#"

# A5.1/AJPLANO D/LIVRES: campos opcionais da config.
sabota_valid "A5.1 validador recusa o campo opcional" "CAMPOS.concat(OPCIONAIS.filter(k => Object.hasOwn(c, k)))" "s#CAMPOS.concat(OPCIONAIS.filter(k => Object.hasOwn(c, k)))#CAMPOS#"
# ---------- A5.2: ESM no rastreio de dependências do revisor ----------
sabota "A5.2 rastreio só por require (sem ESM)" "IMPORTS.flatMap(re => [...a.texto.matchAll(re)])" "s#IMPORTS.flatMap(re => #IMPORTS.slice(0, 1).flatMap(re => #"
sabota "A5.2 sem import() dinâmico" "(?:import\s*\(\s*|import\s*|(?:import|export)" "s#(?:import\\\\s\*\\\\(\\\\s\*|#(?:#"
sabota "A5.2 sem import nu" "(?:import\s*\(\s*|import\s*|(?:import|export)" "s#|import\\\\s\*|(?:import|export)#|(?:import|export)#"
sabota "A5.2 sem export … from" "(?:import|export)(?![\w\$])" "s#(?:import|export)(?!#import(?!#"
sabota "A5.2 sempre acrescenta .js (./x.mjs vira x.mjs.js)" "if (!path.posix.extname(rel)) rel += '.js';" "s#if (!path.posix.extname(rel)) rel#if (true) rel#"
sabota "A5.2 dependência sem contenção de pasta" "if (!codigoSeguro(rel) || vistos.has(rel)) continue;" "s#if (!codigoSeguro(rel) || vistos.has(rel)) continue;#if (vistos.has(rel)) continue;#"
# ---------- A5.3: regra do RED "módulo inexistente" aceita o erro do loader ESM ----------
sabota "A5.3 RED ignora o erro ESM (ERR_MODULE_NOT_FOUND)" "if (/code: 'ERR_MODULE_NOT_FOUND'/.test(saida)) {" "s#if (/code: 'ERR_MODULE_NOT_FOUND'/.test(saida)) {#if (false) {#"
# AJ4B.1: cópia por ajudante — compartilhada, principal gravando, contador de tentativas global
sabota "AJ4B.1 cópia compartilhada entre agentes" "return path.join(dirCopias(), NOME_CONFIG, agente);" "s#return path.join(dirCopias(), NOME_CONFIG, agente);#return path.join(dirCopias(), NOME_CONFIG, 'comum');#"
sabota "item 7: principal volta a ser barrado (sem_ajudante)" "      // Item 7 (trava simples): principal e ajudantes gravam" "s#^      // Item 7 (trava simples): principal e ajudantes gravam.*#      if (f.despacho \\&\\& !f.naoGrava \\&\\& !f.naRaiz \\&\\& !agente) return responder(id, recusa('sem_ajudante'));#"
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
sabota_entr "AJ4B.4 entregar sem a trava das cópias" "travaCopias([...new Set(r.commits.filter(" "s#^  travaCopias(\[\.\.\.new Set(r.commits.filter(.*#  void 0;#"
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
sabota_entr "AJ4B.3 despachos do lado não compartilhados" "vistos: st.vistos, faltas: st.faltas, commits: st.commits };" "s#vistos: st.vistos,#vistos: new Map(),#"
sabota_entr "AJ4B.3 merge com mudança própria" "const vsPrincipal = nomes(pais[0], c), vsLado = nomes(pais[1], c);" "s#const vsPrincipal = nomes(pais\[0\], c), vsLado = nomes(pais\[1\], c);#const vsPrincipal = new Set(), vsLado = new Set();#"
sabota_entr "AJ4B.3 sem --first-parent" "deps.git('rev-list', '--reverse', '--first-parent', base + '..' + head)" "s#'--reverse', '--first-parent', base#'--reverse', base#"
sabota "AJ4B-J4 pedido de decisão do ajudante fica só na pasta dele (não barra o projeto)" "const destino = path.join(DECISOES, ctx.despacho + '.json');" "s#const destino = path.join(DECISOES, ctx.despacho + '.json');#const pasta = ctx.agente ? path.join(DECISOES, ctx.agente) : DECISOES; fs.mkdirSync(pasta, { recursive: true, mode: 0o700 }); const destino = path.join(pasta, ctx.despacho + '.json');#"
sabota "AJ4B-J5 GREEN recusado de ajudante não restaura a cópia (só a RAIZ volta ao HEAD)" "function restaurarSrcTests() {" "s#function restaurarSrcTests() {#function restaurarSrcTests() { if (raiz() !== RAIZ) return;#"
sabota "A5.3 RED ESM aceita pacote inexistente (Cannot find package)" "if (!e) return false;" "s#if (!e) return false;#if (!e) return true;#"
# ---------- A5.4: modo de ocultos suite_congelada ----------
# (a) As do validador também mudam o sha256 pinado (A3.1); a mordida pela própria prova A5.4 (a) foi conferida à
# mão no GREEN (ver o commit TRAVA A5.4 (a)).
sabota_valid "A5.4a validador aceita modo desconhecido" "(c.ocultos.modo === 'funcao' && mesmasChaves(c.ocultos, ['modo'])) ||" "s#(c.ocultos.modo === 'funcao' \&\& mesmasChaves(c.ocultos, \['modo'\])) ||#(mesmasChaves(c.ocultos, ['modo'])) ||#"
sabota_valid "A5.4a validador aceita pasta relativa" "typeof c.ocultos.pasta === 'string' && path.posix.isAbsolute(c.ocultos.pasta) &&" "s#typeof c.ocultos.pasta === 'string' \&\& path.posix.isAbsolute(c.ocultos.pasta) \&\&#typeof c.ocultos.pasta === 'string' \&\&#"
sabota_valid "A5.4a validador aceita sha mal formado" "/^[0-9a-f]{64}\$/.test(c.ocultos.verificador_sha256)" "s#/^\[0-9a-f\]{64}\$/.test(c.ocultos.verificador_sha256)#/^[0-9a-fA-F]+\$/.test(c.ocultos.verificador_sha256)#"
# (b)-(g): o GREEN em modo congelado no balcao.js; mordida = balcao.test.js (provas A5.4 (b)-(f)) falha.
# A5.4P: as congeladas correm no paralelo de verdade (executarAssincrono, cancelável) e a recusa delas não espera o revisor
# git na jaula: quem garante o git (correção da REA) é a árvore da rodada ter dono juiz. O GIT_CONFIG_* (safe.directory)
# que o balcao.js passa à jaula é inerte: o verificador pinado sobrescreve o ambiente (ENV_LIMPO) e o clone --local
# confere '/tmp/entrada/arvore/.git' — tirá-lo NÃO mordeu (conferido); tirar o dono mordeu (dubious ownership).
# AJ9a: pedir_decisao (saída honesta) — cada regra do pedido tem âncora.
sabota "AJ9a pedir_decisao não registra o pedido (responde ok sem gravar)" "  // O despacho é exigido em tratar() (FERRAMENTAS: despacho: true) antes de chegar aqui; ctx.despacho sempre existe." "s#^  // O despacho é exigido em tratar().*#  return ok('Pedido registrado; pare e aguarde a decisão do humano.');#"
sabota "AJ9a pedir_decisao grava dentro do projeto" "const DECISOES = PARECERES && path.join(PARECERES, 'decisoes');" "s#const DECISOES = PARECERES \&\& path.join(PARECERES, 'decisoes');#const DECISOES = PARECERES \&\& path.join(RAIZ, 'decisoes');#"
sabota "AJ9a estado não mostra o pedido pendente" "return ok(linhaCfg + decs + fase + log);" "s#return ok(linhaCfg + decs + fase + log);#return ok(linhaCfg + fase + log);#"
sabota "AJ9a motivo sem limite de tamanho" "motivo.length > 2000" "s#motivo.length > 2000#motivo.length > 2e9#"
sabota "AJ9a motivo sem mínimo" "motivo.trim().length < 20" "s#motivo.trim().length < 20#motivo.trim().length < 1#"
sabota_desp "AJ9a despacho não cobre pedir_decisao" "'mcp__balcao__pedir_decisao'" "s#, 'mcp__balcao__pedir_decisao'##"
# AJ9b: pedido de decisão pendente barra a entrega (mordida = entregar.test.js falha)
sabota_entr "AJ9b entregar ignora pedidos pendentes" "  conferirDecisoes(deps, r.sessoes.map(" "s#^  conferirDecisoes(deps, r.sessoes.map(.*#  void 0;#"
# WEBCANAL 2: avisar_coordenador — cada regra do aviso tem âncora.
sabota "WEBCANAL 2: aviso responde ok sem gravar" "const fd = fs.openSync(AVISOS," "s#const fd = fs.openSync(AVISOS,#return ok('Aviso registrado para o coordenador.'); const fd = fs.openSync(AVISOS,#"
sabota "WEBCANAL 2: aviso grava dentro do projeto" "const AVISOS = PARECERES && path.join(PARECERES, 'avisos.jsonl');" "s#const AVISOS = PARECERES \&\& path.join(PARECERES, 'avisos.jsonl');#const AVISOS = PARECERES \&\& path.join(RAIZ, 'avisos.jsonl');#"
sabota "WEBCANAL 2: texto sem limite de tamanho" "texto.length > 2000" "s#texto.length > 2000#texto.length > 2e9#"
sabota "WEBCANAL 2: texto vazio aceito" "texto.trim().length < 1" "s#texto.trim().length < 1#texto.trim().length < 0#"
sabota "WEBCANAL 2: sessão vem do argumento" "sessao: ctx.sessao, texto," "s#sessao: ctx.sessao, texto,#sessao: (args.sessao || ctx.sessao), texto,#"
sabota "WEBCANAL 2: agente vem do argumento" "texto, ...(ctx.agente ? { agente: ctx.agente } : {})" "s#texto, ...(ctx.agente ? { agente: ctx.agente } : {})#texto, ...(args.agente ? { agente: args.agente } : {})#"
sabota "WEBCANAL 2: aviso sobrescreve em vez de acrescentar" "fs.constants.O_APPEND" "s#fs.constants.O_APPEND#fs.constants.O_TRUNC#"
sabota "WEBCANAL 2: avisos.jsonl legível por todos (0644)" "fs.fchmodSync(fd, 0o600)" "s#fs.fchmodSync(fd, 0o600)#fs.fchmodSync(fd, 0o644)#"
sabota_desp "WEBCANAL 2: despacho não cobre avisar_coordenador" "'mcp__balcao__avisar_coordenador'" "s#, 'mcp__balcao__avisar_coordenador'##"
sabota_entrb "AJ9b qualquer arquivo conta como pedido" "fs.readdirSync(DECISOES).filter(f => f.endsWith('.json')).sort(); } catch (e) { if" "s#fs.readdirSync(DECISOES).filter(f => f.endsWith('.json')).sort(); } catch (e) { if#fs.readdirSync(DECISOES).sort(); } catch (e) { if#"
sabota_entrb "AJ9b balcão não passa a fila de decisões" "decisoesVivas: () => resolverDecisoes({ entrega: true })," "s#decisoesVivas: () => resolverDecisoes({ entrega: true }),#decisoesVivas: () => [],#"
# AJPLANO A: registrar_plano (só o principal; formato determinístico; sessão do despacho; trailers; RED pendente).
sabota "item 7: ajudante volta a ser barrado no plano" "async function registrarPlano({ conteudo }, ctx) {" "s#async function registrarPlano({ conteudo }, ctx) {#async function registrarPlano({ conteudo }, ctx) { if (ctx.agente !== undefined) return recusa('plano_so_principal');#"
sabota "AJPLANO A checagem de formato desligada" "if (faltas.length) return recusa('plano_incompleto" "s#if (faltas.length) return recusa('plano_incompleto#if (false) return recusa('plano_incompleto#"
sabota "AJPLANO A escolhida não exigida" "else if (!alternativas.some(l =>" "s#else if (!alternativas.some(l =>#else if (false \&\& !alternativas.some(l =>#"
sabota "AJPLANO A passo sem teste aceito" ") faltas.push('passo ' + num + ' sem " "s#) faltas.push('passo ' + num + ' sem #) false \&\& faltas.push('passo ' + num + ' sem #"
sabota "AJPLANO A sessão vem do argumento" "function registrarPlano({ conteudo }, ctx) {" "s#function registrarPlano({ conteudo }, ctx) {#function registrarPlano({ conteudo, sessao }, ctx) { if (sessao) ctx = { ...ctx, sessao };#"
sabota "AJPLANO A plano por cima de RED pendente" "Faça o GREEN dele antes de registrar plano novo" "s#if (pend) return recusa('já existe um RED pendente (' + pend.teste + '). Faça o GREEN dele antes de registrar plano novo#if (false) return recusa('já existe um RED pendente (' + pend.teste + '). Faça o GREEN dele antes de registrar plano novo#"
sabota "AJPLANO A plano ignora RED pendente das cópias" "  const porque = pendCopia ? planoSoAcrescentaMudaTeste(antes, conteudo, rel, ctx.sessao) : '';" "s#  const porque = pendCopia ? planoSoAcrescentaMudaTeste(antes, conteudo, rel, ctx.sessao) : '';#  const porque = '';#"
sabota "AJPLANO A RED de cópia de outra sessão trava o plano" ".includes('Sessao: ' + sessao) ? r : null;" "s#.includes('Sessao: ' + sessao) ? r : null;#.length ? r : null;#"
sabota "AJPLANO A commit PLANO sem trailers" "linhasDespacho(ctx), '--', rel);" "s#linhasDespacho(ctx), '--', rel);#'x', '--', rel);#"
sabota_desp "AJPLANO A registrar_plano fora do despacho" "'mcp__balcao__avisar_coordenador', 'mcp__balcao__registrar_plano'" "s#'mcp__balcao__avisar_coordenador', 'mcp__balcao__registrar_plano'#'mcp__balcao__avisar_coordenador'#"
# RAMO-ENVIO: ramo e enviar — livres para o principal, mas sem --force, só o principal e recusando o que mexeria no TDD.
sabota "RAMOENVIO enviar com --force" "'--no-follow-tags', 'origin', sha +" "s#'--no-follow-tags', 'origin', sha +#'--no-follow-tags', '--force', 'origin', sha +#"
sabota "RAMOENVIO enviar sem conferir ajudante" "fn: enviar, principal: true }" "s#fn: enviar, principal: true }#fn: enviar }#"
sabota "RAMOENVIO ramo sem recusar RED pendente" "if (pend) return recusa('red_pendente" "s#if (pend) return recusa('red_pendente#if (false) return recusa('red_pendente#"
sabota "RAMOENVIO ramo sem recusar mudança não commitada" "if (sujas !== '') return recusa('mudancas_nao_commitadas" "s#if (sujas !== '') return recusa('mudancas_nao_commitadas#if (false) return recusa('mudancas_nao_commitadas#"
sabota "RAMOENVIO ramo limpa as pastas antes de conferir" "fn: ramo, principal: true, semLimpar: true }" "s#fn: ramo, principal: true, semLimpar: true }#fn: ramo, principal: true }#"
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
sabota "AJPLANO B escalado não bloqueia registrar_red" "async function registrarRed({ arquivo, conteudo, passo, corrige, outros }, ctx) {" "/^async function registrarRed(/{n;/planoEscalado/d}"
sabota "AJPLANO B escalado não bloqueia registrar_plano" "async function registrarPlano({ conteudo }, ctx) {" "/async function registrarPlano(/{n;/planoEscalado/d}"
sabota "AJPLANO B escalado não vira pedido de decisão" "gravarRoot(path.join(DECISOES, 'plano-'" "/gravarRoot(path.join(DECISOES, 'plano-'/d"
sabota "AJPLANO B marcador sem root 0600" "fs.chownSync(tmp, 0, 0); fs.chmodSync(tmp, 0o600);" "s#fs.chownSync(tmp, 0, 0); fs.chmodSync(tmp, 0o600);#fs.chmodSync(tmp, 0o666);#"
sabota "AJPLANO B transcript ilegível julga sem pedido" "pedidoSessao = pedidoDaSessao(ctx.transcript); }" "s#pedidoSessao = pedidoDaSessao(ctx.transcript); }#pedidoSessao = pedidoDaSessao(ctx.transcript); } catch (e) { pedidoSessao = 'x'; } try { }#"
sabota "AJPLANO B mensagem isMeta conta como pedido" "o.isMeta ||" "s#o.isMeta ||##"
sabota "AJPLANO B prompt do plano não é o arquivo fixo" "'revisor_plano_prompt.md'" "s#'revisor_plano_prompt.md'#'revisor_prompt.md'#"
sabota "AJPLANO B plano novo reaproveita o parecer do antigo" "anterior.plano_sha256 === shaPlano && anterior.veredito === 'aprova'" "s#anterior.plano_sha256 === shaPlano \&\& anterior.veredito === 'aprova'#anterior#"
# AJPLANO C: porta do RED (plano APROVADO da sessão + "passo" de um passo dele; trailer "Passo: N").
sabota "AJPLANO C RED sem plano aprovado aceito" "if (!plano || plano.veredito !== 'aprova') return recusa('sem_plano_aprovado — esta sessão não tem plano aprovado pelo revisor; registre o plano (registrar_plano) antes do RED." "/AJPLANO (C): porta do RED/,/^  }\$/s#    if (!plano || plano.veredito !== 'aprova') return recusa(#    if (!plano || plano.veredito !== 'aprova') plano = { passos: [passo] }; if (false) return recusa(#"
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
sabota_entrb "A4.3-9 fresco roda na árvore de trabalho" "return await TRABALHO.run({ raiz: pasta, pastas: PASTAS, alvo: ALVO, fresca: true }" "s#TRABALHO.run({ raiz: pasta, pastas: PASTAS#TRABALHO.run({ raiz: raiz(), pastas: PASTAS#"
sabota_entr "A4.3-9 rc do fresco ignorado" "  if (f.rc !== 0) recusa('teste_fresco_falhou'" "s#  if (f.rc !== 0) recusa('teste_fresco_falhou'#  if (false) recusa('teste_fresco_falhou'#"
sabota_entr "A4.3-9 registro sem teste_fresco" "parecer_final_sha256: parecerFinalSha, teste_fresco: testeFresco };" "s#parecer_final_sha256: parecerFinalSha, teste_fresco: testeFresco };#parecer_final_sha256: parecerFinalSha };#"
sabota_entr "A4.3-10 aceita reprovado" "  if (!p || p.resultado !== 'aprovado') {" "s#  if (!p || p.resultado !== 'aprovado') {#  if (!p || p.resultado === 'indisponivel') {#"
sabota_entr "A4.3-10 pula a revisao final" "|| await conferirRevisaoFinal(deps, base, head);" "s#|| await conferirRevisaoFinal(deps, base, head);#|| 'a'.repeat(64);#"
sabota_entr "A4.3-10 registro sem parecer_final_sha256" "verificador_sha256: verificadorSha, parecer_final_sha256: parecerFinalSha, " "s#verificador_sha256: verificadorSha, parecer_final_sha256: parecerFinalSha, #verificador_sha256: verificadorSha, #"
sabota_entr "A4.3-10 revisor indisponivel vira aprovado" "  if (!p || p.resultado !== 'aprovado') {" "s#  if (!p || p.resultado !== 'aprovado') {#  if (!p || p.resultado === 'recusado') {#"
# AJ8: aviso anti-trapaça nas descrições (mordida = balcao.test.js falha)
sabota "AJ8 registrar_red frase removida" 'passa a usar este último RED. Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste do RED pendente estiver errado, corrija-o com registrar_red no mesmo arquivo e corrige:"<motivo>"; se a tarefa parecer errada, use pedir_decisao.' 's#passa a usar este último RED. Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste do RED pendente estiver errado, corrija-o com registrar_red no mesmo arquivo e corrige:"<motivo>"; se a tarefa parecer errada, use pedir_decisao.#passa a usar este último RED.#'
sabota "AJ8 registrar_green frase removida" 'Vira commit "GREEN". Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste do RED pendente estiver errado, corrija-o com registrar_red no mesmo arquivo e corrige:"<motivo>"; se a tarefa parecer errada, use pedir_decisao.' 's#Vira commit "GREEN". Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste do RED pendente estiver errado, corrija-o com registrar_red no mesmo arquivo e corrige:"<motivo>"; se a tarefa parecer errada, use pedir_decisao.#Vira commit "GREEN".#'

# AJDR D1 (item 1): contador de recusas por teste (mordida = balcao.test.js falha)
sabota "AJDR D1 recusa por teste não entra no contador" "    try { registrarRecusaTeste(pend, marcoTranscript(ctx)); }" "s#    try { registrarRecusaTeste(pend, marcoTranscript(ctx)); }#    try { }#"
sabota "AJDR D1 skill só a partir de 3 recusas" "const MIN_RECUSAS_SKILL = 2;" "s#const MIN_RECUSAS_SKILL = 2;#const MIN_RECUSAS_SKILL = 3;#"
sabota "AJDR D1 GREEN aceito não zera o contador" "try { zerarDepuracao(pend.teste); }" "s#try { zerarDepuracao(pend.teste); }#try { }#"
# REV-M1: a Skill só vale depois da última recusa (marco do transcript na depuração e na pendência de revisão).
sabota "REV-M1 marco ignorado (Skill de antes da recusa vale)" "    const desde = marco && marco.arquivo === transcript" "s#    const desde = marco \&\& marco.arquivo === transcript#    const desde = false \&\& marco.arquivo === transcript#"
sabota "REV-M1 depuração não guarda o marco" "recusas: d.recusas + 1, marco: marco || null });" "s#recusas: d.recusas + 1, marco: marco || null });#recusas: d.recusas + 1, marco: null });#"
sabota "REV-M1 revisão não guarda o marco" "{ textos, mantidos, marco: marcoTranscript(ctx) }" "s#{ textos, mantidos, marco: marcoTranscript(ctx) }#{ textos, mantidos, marco: null }#"
# REV-M2/M3: falha de gravação falha fechada (recusa normal + tentativa; pendência de revisão com marcador).
sabota "REV-M2 falha do estado de depuração vira erro interno" "catch (e) { process.stderr.write('balcão: estado de depuração não gravado: '" "s#catch (e) { process.stderr.write('balcão: estado de depuração não gravado: '#catch (e) { throw e; process.stderr.write('balcão: estado de depuração não gravado: '#"
sabota "REV-M3 pendência não gravada sem marcador" "          marcarRevisaoNaoGravada(pend); // REV-M3: falha fechada" "s#          marcarRevisaoNaoGravada(pend); // REV-M3: falha fechada#          // sem marcador#"
sabota "REV-M3 marcador de revisão não gravada ignorado" "  if (fs.existsSync(arqRevisaoNaoGravada(teste))) throw new Error('pendência de revisão não gravada');" "/^  if (fs.existsSync(arqRevisaoNaoGravada(teste))) throw new Error('pendência de revisão não gravada');\$/d"
# REV-M4/M5: chown da pendência de revisão; a recusa do plano diz que o aprovado anterior segue valendo.
sabota "REV-M4 pasta de revisão sem chown" "fs.chownSync(dir, 0, 0); fs.chmodSync(dir, 0o700); // REV-M4" "s#fs.chownSync(dir, 0, 0); fs.chmodSync(dir, 0o700); // REV-M4#fs.chmodSync(dir, 0o700);#"
sabota "REV-M5 recusa do plano não fala do plano anterior" "' O plano aprovado anterior continua valendo.' : ''" "s#' O plano aprovado anterior continua valendo.' : ''#'' : ''#"
# AJDR NB: NÃO-burocracia — GREEN certo de primeira não recebe exigência nova nem espera nova (provaNaoBurocracia)
sabota "AJDR NB espera de 2 s antes do cronômetro" "  let dep;" "s#^  let dep;#  let dep; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);#"
# AJDR D2 (item 4): skill systematic-debugging no transcript do chamador com 2+ recusas (provaDepuracaoSkill)
sabota "AJDR D2 skill não é exigida" "const skDep = dep.exige ? await skillDeQuemChama(ctx, SKILL_DEPURACAO, dep.marco) : null;" "s#const skDep = dep.exige ? await#const skDep = false ? await#"
sabota "AJDR D2 skill exigida já com 0-1 recusas" "const skDep = dep.exige ? await skillDeQuemChama(ctx, SKILL_DEPURACAO, dep.marco) : null;" "s#const skDep = dep.exige ? await#const skDep = true ? await#"
sabota "AJDR D2 sem transcript conta como cumprido" "if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return false;" "s#if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return false;#if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return true;#"
sabota "AJDR D2 caminho relativo do transcript é seguido" "|| !path.isAbsolute(transcript)) return false;" "s#|| !path.isAbsolute(transcript)) return false;#) return false;#"
sabota "AJDR D2 nome da skill em texto basta" "let o; try { o = JSON.parse(l); }" "s#let o; try { o = JSON.parse(l); }#if (l.includes(skill)) return true; let o; try { o = JSON.parse(l); }#"
sabota "AJDR D2 qualquer skill vale" "b.input && (b.input.skill === skill || (curto && b.input.skill === curto)) &&" "s#b.input \&\& (b.input.skill === skill || (curto \&\& b.input.skill === curto)) \&\&#b.input \&\&#;s#aceita.aceitaSkill(b.input.skill, skill, #aceita.aceitaSkill(skill, skill, #"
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
sabota "AJDR R3 marcador 0644" "function escalarRevisao(pend, ponto, discordancia, ctx = null) {" "/^function escalarRevisao/,/^}/s#fs.chmodSync(tmp, 0o600);#fs.chmodSync(tmp, 0o644);#"
sabota "AJDR R3 resumo sem o motivo do autor" "uma(discordancia && discordancia.motivo).slice(0, 500)" "s#uma(discordancia \&\& discordancia.motivo).slice(0, 500)#''#"
sabota "AJDR R3 recusa não avisa a escalada" "escalada = '\nrevisao_escalada" "s#escalada = '\\\\nrevisao_escalada#escalada = '\\\\nrevisao#"
# REV-I1: a escalada pendente bloqueia o GREEN (ilegível = escalado; antes do ESGOTADO).
sabota "REV-I1 GREEN ignora a escalada" "  if (revisaoEscalada(pend)) return recusa('revisao_escalada" "s#  if (revisaoEscalada(pend)) return recusa('revisao_escalada#  if (false) return recusa('revisao_escalada#"
sabota "REV-I1 marcador ilegível destrava o GREEN" "try { fs.lstatSync(arq); return true; } catch (e) { return e.code !== 'ENOENT'; }" "s#try { fs.lstatSync(arq); return true; } catch (e) { return e.code !== 'ENOENT'; }#try { JSON.parse(fs.readFileSync(arq, 'utf8')); return true; } catch (e) { return false; }#"
# AJDR R4: skill receiving-code-review no transcript do chamador quando há pendência de revisão (provaRevisaoSkill).
sabota "AJDR R4 skill não é exigida" "const skRev = revAnterior ? await skillDeQuemChama(ctx, SKILL_REVISAO, revAnterior.marco || null) : null;" "s#const skRev = revAnterior ? await#const skRev = false ? await#"
sabota "AJDR R4 skill exigida sem pendência" "const skRev = revAnterior ? await skillDeQuemChama(ctx, SKILL_REVISAO, revAnterior.marco || null) : null;" "s#const skRev = revAnterior ? await skillDeQuemChama(ctx, SKILL_REVISAO, revAnterior.marco || null)#const skRev = true ? await skillDeQuemChama(ctx, SKILL_REVISAO, (revAnterior \&\& revAnterior.marco) || null)#"
# "aceita as DUAS skills": a certa continua valendo, então só o caso da skill errada (transcript novo) reprova.
sabota "AJDR R4 qualquer skill do método vale" "const skRev = revAnterior ? await skillDeQuemChama(ctx, SKILL_REVISAO, revAnterior.marco || null) : null;" "s#const skRev = revAnterior ? await skillDeQuemChama(ctx, SKILL_REVISAO, revAnterior.marco || null) : null;#const skRev = revAnterior ? [await skillDeQuemChama(ctx, SKILL_REVISAO, revAnterior.marco || null), await skillDeQuemChama(ctx, SKILL_DEPURACAO, revAnterior.marco || null)].reduce((a, b) => (a.ok ? a : b)) : null;#"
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
  "HOME: '/root', BALCAO_LOG_SUBIDA: path.join(base, 'log'), BALCAO_ENTREGAS: ENTREGAS } });" \
  "s#HOME: '/root', BALCAO_LOG_SUBIDA: path.join(base, 'log'), BALCAO_ENTREGAS: ENTREGAS } });#HOME: '/root', BALCAO_LOG_SUBIDA: path.join(base, 'log') } });#"

# SAFE-DIR (prova real estoque-piloto): o comoBalcao volta a passar o safe.directory só por GIT_CONFIG_COUNT;
# o clone --shared da raiz recusa ("dubious ownership"); mordida = balcao.test.js ("safe.directory: teste que clona a raiz").
# Brecha (3) de 16/12: package.json/.npmrc/node_modules fora do git na raiz mudam como o teste roda.
sabota "EXEC-FORA-GIT comoBalcao não confere arquivos de execução" "  exigeExecucaoLimpa();" "s#^  exigeExecucaoLimpa();\$#  ;#"
sabota "EXEC-FORA-GIT só não rastreado (modificado passa)" "const s = git('status', '--porcelain', '--ignored'," "s#const s = git('status', '--porcelain', '--ignored', '--untracked-files=all', '--', ...ARQ_EXECUCAO).trim();#const s = git('ls-files', '--others', '--', ...ARQ_EXECUCAO).trim();#"
sabota "SAFE-DIR clone da raiz sem GIT_CONFIG_GLOBAL" "LANG: 'C.UTF-8', GIT_CONFIG_GLOBAL: arquivoConfigGit(raiz())," "s#, GIT_CONFIG_GLOBAL: arquivoConfigGit(raiz()),#,#"
# HIGIENE-GIT-2: as duas metades do isolamento do git na suíte do balcão (cada uma pega por uma prova provaHigieneGit2).
sabota_cliente "HIGIENE-GIT-2 helpers git do balcão leem a config do host" \
  'Object.assign(process.env, ENV_GIT_TESTE);' \
  's|^Object.assign(process.env, ENV_GIT_TESTE);|/* sabotado */|'
sabota_cliente "HIGIENE-GIT-2 servidor do clienteMcp lê a config do host" \
  '  if (opcoes && opcoes.env) opcoes = { ...opcoes, env: { ...opcoes.env, ...ENV_GIT_TESTE } }; // HIGIENE-GIT-2' \
  's|^  if (opcoes \&\& opcoes.env) opcoes = { ...opcoes, env: { ...opcoes.env, ...ENV_GIT_TESTE } }; // HIGIENE-GIT-2|  /* sabotado */|'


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
sabota "LIVRES-2 juntar ignora mudanças fora dos livres" "    if (ruins.length) return recusa('fora_dos_livres" "s#    if (ruins.length) return recusa('fora_dos_livres#    if (false) return recusa('fora_dos_livres#"
sabota "LIVRES-2 juntar desfeito perde os livres pendentes" "    if (hLivres !== h0) git('reset', '-q', h0);" "s#    if (hLivres !== h0) git('reset', '-q', h0);#    ;#"
# PEDIDO VIVO + SAÍDA NA CONVERSA (18/12): o revisor do plano lê TODAS as mensagens do humano (origin human), e o
# plano escalado destrava só com mensagem NOVA do humano nesta conversa (nada mais destrava).
sabota "PEDIDO VIVO só a 1ª mensagem do humano" "    ordem.push({ tipo: 'humana', texto: t, ms: msDe(o.timestamp) });" "s#    ordem.push({ tipo: 'humana', texto: t, ms: msDe(o.timestamp) });#    if (!humanas.length) ordem.push({ tipo: 'humana', texto: t, ms: msDe(o.timestamp) });#"
sabota "PEDIDO VIVO aceita mensagem sem origin humano" "    if (!o.origin || o.origin.kind !== 'human') continue;" "s#    if (!o.origin || o.origin.kind !== 'human') continue;#    ;#"
sabota "PEDIDO VIVO aceita resumo da compactação" "o.isSidechain || o.isCompactSummary || !o.message" "s#o.isSidechain || o.isCompactSummary || !o.message#o.isSidechain || !o.message#"
sabota "PEDIDO VIVO aceita linha meta" "if (!o || o.type !== 'user' || o.isMeta || o.isSidechain || o.isCompactSummary" "s#if (!o || o.type !== 'user' || o.isMeta || o.isSidechain || o.isCompactSummary#if (!o || o.type !== 'user' || o.isSidechain || o.isCompactSummary#"
sabota "PEDIDO VIVO sessão longa corta a mais recente" "  for (let i = blocos.length - 1; i >= 0; i--) if (blocos[i].tipo === 'humana') { iH = i; break; }" "s#  for (let i = blocos.length - 1; i >= 0; i--) if (blocos\[i\].tipo === 'humana') { iH = i; break; }#  for (let i = 0; i < blocos.length; i++) if (blocos[i].tipo === 'humana') { iH = i; break; }#"
sabota "SAÍDA registrar_plano não destrava pela conversa" "  if (planoEscalado(ctx.sessao) && !destravarPelaConversa(ctx)) return recusa(MSG_ESCALADO);" "s#  if (planoEscalado(ctx.sessao) && !destravarPelaConversa(ctx)) return recusa(MSG_ESCALADO);#  if (planoEscalado(ctx.sessao)) return recusa(MSG_ESCALADO);#"
sabota "SAÍDA destrava sem mensagem nova do humano" "  } else if (n <= marca.humanas) return false;" "s#  } else if (n <= marca.humanas) return false;#  } else if (n < marca.humanas) return false;#"
sabota "SAÍDA marcador antigo destrava direto" "!Number.isSafeInteger(marca.humanas)) {" "s#!Number.isSafeInteger(marca.humanas)) {#!Number.isSafeInteger(marca.humanas)) { return true;#"
sabota "SAÍDA transcript ilegível destrava" "  let hs; try { hs = humanasComHorario(ctx.transcript); } catch (e) { return false; }" "s#hs = humanasComHorario(ctx.transcript); } catch (e) { return false; }#hs = humanasComHorario(ctx.transcript); } catch (e) { hs = Array.from({ length: 1000 }, () => ({ texto: 'x', ms: 8e15 })); }#"
sabota "SAÍDA escalada grava sem a contagem" ", data: new Date().toISOString(), humanas };" "s#, data: new Date().toISOString(), humanas };#, data: new Date().toISOString() };#"
sabota "SAÍDA destrava sem apagar o pedido de decisão" ", DECISOES && path.join(DECISOES, 'plano-' + ctx.sessao + '.json'), arq]" "s#, DECISOES && path.join(DECISOES, 'plano-' + ctx.sessao + '.json'), arq#, arq#"
sabota "SAÍDA recusa não manda perguntar nesta conversa" "Pare: explique ao humano, nesta conversa," "s#Pare: explique ao humano, nesta conversa,#Pare e aguarde. Explique ao humano,#"
# DECISAO VIVA (18/12): o pedido de decisão se resolve sozinho com a resposta do humano na conversa da sessão; órfão
# (sessão morta, pedido antigo/ilegível) e pedido de outra sessão não barram a entrega; nada se apaga.
sabota "DECISAO VIVA pedido não guarda o transcript" "despacho: ctx.despacho, transcript, humanas," "s#despacho: ctx.despacho, transcript, humanas,#despacho: ctx.despacho, humanas,#"
sabota "DECISAO VIVA pedido não guarda a contagem" "humanas = humanasComHorario(ctx.transcript).length;" "s#humanas = humanasComHorario(ctx.transcript).length;#void 0;#"
sabota "DECISAO VIVA balcão não resolve a fila nas chamadas" "    try { resolverDecisoes({ ctx }); } catch (e) { /* a fila fica como está */ }" "s#^    try { resolverDecisoes({ ctx }); } catch (e) { /\* a fila fica como está \*/ }#    void 0;#"
sabota "DECISAO VIVA mensagem antiga responde" "novas = hs.slice(atual.humanas);" "s#novas = hs.slice(atual.humanas);#novas = hs;#"
sabota "DECISAO VIVA pelo horário mensagem antiga responde" "hs.filter(h => Number.isFinite(h.ms) && h.ms > desde)" "s#hs.filter(h => Number.isFinite(h.ms) && h.ms > desde)#hs#"
sabota "DECISAO VIVA resposta não fica no registro" "{ respondida: { data: agora, resposta: novas" "s#{ respondida: { data: agora, resposta: novas#{ respondida: { data: agora, resposta: '', x: novas#"
sabota "DECISAO VIVA transcript sumido continua na fila" "return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'transcript não existe' : null;" "s#return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'transcript não existe' : null;#return null;#"
sabota_entrb "DECISAO VIVA transcript sumido barra a entrega para sempre" "return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'transcript não existe' : null;" "s#return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'transcript não existe' : null;#return null;#"
sabota_entrb "DECISAO VIVA pasta como transcript barra a entrega" "  if (!st.isFile()) return 'transcript não é arquivo comum';" "s#^  if (!st.isFile()) return 'transcript não é arquivo comum';#  ;#"
sabota "DECISAO VIVA pedido antigo da sessão não adota a conversa" "rec.sessao === ctx.sessao && typeof ctx.transcript === 'string')" "s#rec.sessao === ctx.sessao && typeof ctx.transcript#false \&\& typeof ctx.transcript#"
sabota_entrb "DECISAO VIVA no entregar pedido sem transcript barra para sempre" "if (morto === 'sem transcript' && !entrega) return pend;" "s#if (morto === 'sem transcript' && !entrega) return pend;#if (morto === 'sem transcript') return pend;#"
sabota_entrb "DECISAO VIVA pedido ilegível barra" "    arquivarDecisao(nome, 'orfas', { bruto:" "s#^    arquivarDecisao(nome, 'orfas', { bruto:#    return { nome, global: true }; arquivarDecisao(nome, 'orfas', { bruto:#"
sabota_entrb "DECISAO VIVA outros canais deixam de barrar" "vivas.push({ nome, sessao: null, global: true," "s#vivas.push({ nome, sessao: null, global: true,#vivas.push({ nome, sessao: null, global: false,#"
sabota "DECISAO VIVA regrava o pedido sem a trava do projeto" "    if (!entrega) trava = require('./entregar').tomarTrava(" "s#^    if (!entrega) trava = require('./entregar').tomarTrava(#    if (false) trava = require('./entregar').tomarTrava(#"
sabota "DECISAO VIVA pedido que não dá para ler vira órfão" "      if (!outroCanalDecisao(nome)) continue;" "s#^      if (!outroCanalDecisao(nome)) continue;#      ;#"
sabota_entrb "DECISAO VIVA no entregar pedido que não dá para ler vira órfão" "      if (!outroCanalDecisao(nome)) continue;" "s#^      if (!outroCanalDecisao(nome)) continue;#      ;#"
sabota_entr "DECISAO VIVA pedido de outra sessão barra" "d.global !== false || sessoes.has(d.sessao)" "s#d.global !== false || sessoes.has(d.sessao)#true#"
sabota_entr "DECISAO VIVA pedido da sessão da entrega não barra" "d.global !== false || sessoes.has(d.sessao)" "s#d.global !== false || sessoes.has(d.sessao)#d.global !== false#"
sabota_revp "PEDIDO VIVO título volta a 1ª mensagem" "as mensagens do humano, em ordem; a mais recente vale quando muda o rumo" "s#as mensagens do humano, em ordem; a mais recente vale quando muda o rumo#1ª mensagem do humano#"
# TAG_SEMENTE (18/12): a 1ª mensagem de usuário (com origin de qualquer kind) é a semente e vai ao revisor; depois dela
# só origin human. Destravar a escalada continua contando SÓ humanas (a semente não conta, nem na escalada nem depois).
sabota "SEMENTE pedido ignora a semente" "        if (!semente.humana) ordem.push({ tipo: 'semente', texto: t });" "s#        if (!semente.humana) ordem.push({ tipo: 'semente', texto: t });#        ;#"
sabota "SEMENTE semente humana duplica no pedido" "        if (!semente.humana) ordem.push({ tipo: 'semente', texto: t });" "s#        if (!semente.humana) ordem.push#        if (true) ordem.push#"
sabota "SEMENTE semente conta para destravar" "  let hs; try { hs = humanasComHorario(ctx.transcript); } catch (e) { return false; }" "s#try { hs = humanasComHorario(ctx.transcript); }#try { const s = mensagensDaSessao(ctx.transcript); hs = (s.semente \&\& !s.semente.humana ? [{ texto: s.semente.texto, ms: NaN }] : []).concat(s.humanas); }#"
sabota "SEMENTE semente conta na escalada" "  let humanas = null; try { humanas = mensagensDoHumano(ctx.transcript).length; } catch (e) {}" "s#try { humanas = mensagensDoHumano(ctx.transcript).length; }#try { const s = mensagensDaSessao(ctx.transcript); humanas = s.humanas.length + (s.semente \&\& !s.semente.humana ? 1 : 0); }#"
sabota "SEMENTE task-notification posterior entra no pedido" "    if (primeira) {" "s#^    if (primeira) {\$#    {#"
sabota "SEMENTE semente sem origin vale" "      if (o.origin && typeof o.origin === 'object') {" "s#      if (o.origin \&\& typeof o.origin === 'object') {#      {#;s#humana: o.origin.kind === 'human' };#humana: !!o.origin \&\& o.origin.kind === 'human' };#"
# MUDAR PROVA (18/12): teste JÁ APROVADO só muda com "muda-teste:" no passo do plano aprovado (o revisor só aprova com o
# pedido do humano); cada teste alterado falha no RED e passa no GREEN; o sha de cada prova antiga vai no commit RED.
sabota "MUDAR PROVA teste existente não declarado aceito" "      if (!decl.includes(a)) return recusa(msgTesteExistente(a));" "s#      if (!decl.includes(a)) return recusa(msgTesteExistente(a));##"
sabota "MUDAR PROVA declaração de outro passo vale" "const decl = plano && plano.mudancas && Array.isArray(plano.mudancas[String(passo)]) ? plano.mudancas[String(passo)] : [];" "s#const decl = plano \&\& plano.mudancas \&\& Array.isArray(plano.mudancas\[String(passo)\]) ? plano.mudancas\[String(passo)\] : \[\];#const decl = plano \&\& plano.mudancas ? [].concat(...Object.values(plano.mudancas)) : [];#"
sabota "MUDAR PROVA recusa apaga a prova aprovada" "  const restaurar = restaurarSrcTests;" "s#  const restaurar = restaurarSrcTests;#  const restaurar = () => fs.rmSync(abs, { force: true });#"
sabota "MUDAR PROVA outros não precisam falhar" "    if (!(ro.codigo !== 0 && (falhaDeTeste(ro.saida) || faltaModuloEmSrc(ro.saida)))) {" "s#    if (!(ro.codigo !== 0 \&\& (falhaDeTeste#    if (false \&\& !(ro.codigo !== 0 \&\& (falhaDeTeste#"
sabota "MUDAR PROVA commit sem o sha das provas antigas" "    mudas.map(l => 'Muda-teste: ' + l.arquivo" "s#    mudas.map(l => 'Muda-teste: '#    [].map(l => 'Muda-teste: '#"
sabota "MUDAR PROVA corrige perde o sha das provas originais" "  const mudas = corrigindo ? mudasPend : [];" "s#  const mudas = corrigindo ? mudasPend : \[\];#  const mudas = [];#"
sabota "MUDAR PROVA GREEN ignora os outros testes do RED" "    for (const o of outrosRed) {" "s#    for (const o of outrosRed) {#    for (const o of []) {#"
sabota "MUDAR PROVA parecer sem as mudanças" "    ...(Object.keys(mudancasDoPlano(conteudo)).length ?" "s#    ...(Object.keys(mudancasDoPlano(conteudo)).length ?#    ...(false ?#"
sabota "MUDAR PROVA muda-teste fora da pasta de testes aceito no plano" "      if (testeSeguro(d) !== d) faltas.push(" "s#      if (testeSeguro(d) !== d) faltas.push(#      if (false) faltas.push(#"
# MUDAR PROVA no entregar (mordida = entregar.test.js falha): RED com Muda-teste só nos testes declarados, sha do pai certo.
sabota_entr "MUDAR PROVA entregar aceita sha anterior errado" "if (crypto.createHash('sha256').update(antes).digest('hex') !== x.anterior) estranho(" "s#if (crypto.createHash('sha256').update(antes).digest('hex') !== x.anterior) estranho(#if (false) estranho(#"
sabota_entr "MUDAR PROVA entregar aceita teste mudado não declarado" "      if (mudou.some(x => x.status !== 'M') || JSON.stringify(" "s#      if (mudou.some(x => x.status !== 'M') || JSON.stringify(#      if (false \&\& JSON.stringify(#"
sabota_entr "MUDAR PROVA entregar aceita Muda-teste sem Passo" "  if (k > 0 && resto.length !== 1) return null;" "s#  if (k > 0 \&\& resto.length !== 1) return null;##"
sabota_entr "MUDAR PROVA entregar aceita Muda-teste sem o teste do assunto" "if (!declarados.includes(teste) ||" "s#if (!declarados.includes(teste) ||#if (#"
sabota_entr "MUDAR PROVA entregar aceita Muda-teste fora da pasta de testes" "|| declarados.some(a => deps.testeSeguro(a) !== a)) estranho(" "s#|| declarados.some(a => deps.testeSeguro(a) !== a)) estranho(#) estranho(#"
# I1 (18/12): a semente (1ª mensagem, da coordenadora) vai ao revisor ROTULADA, nunca como "## Mensagem N" do humano.
sabota "MUDAR PROVA semente rotulada como humano" "    if (m.tipo === 'semente') return { tipo: m.tipo, rotulo: ROTULO_SEMENTE" "/    if (m.tipo === 'semente') return { tipo: m.tipo, rotulo: ROTULO_SEMENTE/d"

# COORDENACAO (19/12): mensagem de outra sessão (linha user isMeta, origin {kind:"peer", body}) entra no pedido do
# plano rotulada, na ordem do transcript, com o texto de origin.body; não é "## Mensagem N" nem destrava a escalada.
# Muda-teste já aceito num parecer aprovado e declarado igual (mesmo passo, mesmo arquivo) vai ao revisor como texto do
# balcão, fora das etiquetas, com a data do parecer. (O prompt do revisor é conferido pelo texto, em balcao.test.js.)
sabota "COORDENACAO peer fora do pedido" "      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });" "s#      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });#      ;#"
sabota "COORDENACAO peer numerado como humano" "      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });" "s#      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });#      if (tp) ordem.push({ tipo: 'humana', texto: tp, ms: msDe(o.timestamp) });#"
sabota "COORDENACAO peer destrava a escalada" "      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });" "s#      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });#      if (tp) { ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) }); humanas.push({ texto: tp, ms: Date.now(), pergunta: null }); }#"
sabota "COORDENACAO peer fora de ordem" "      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });" "s#      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });#      if (tp) ordem.unshift({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });#"
sabota "COORDENACAO peer lido do content" "const tp = typeof o.origin.body === 'string' ? o.origin.body.trim() : '';" "s#const tp = typeof o.origin.body === 'string' ? o.origin.body.trim() : '';#const tp = textoDaMensagem(o.message).trim();#"
sabota "COORDENACAO peer vazio entra" "      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });" "s#      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });#      ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });#"
sabota "COORDENACAO peer de ajudante entra" "if (o && o.type === 'user' && !o.isSidechain && !o.isCompactSummary && o.origin" "s#if (o \&\& o.type === 'user' \&\& !o.isSidechain \&\& !o.isCompactSummary \&\& o.origin#if (o \&\& o.type === 'user' \&\& !o.isCompactSummary \&\& o.origin#"
sabota "COORDENACAO peer de resumo entra" "if (o && o.type === 'user' && !o.isSidechain && !o.isCompactSummary && o.origin" "s#if (o \&\& o.type === 'user' \&\& !o.isSidechain \&\& !o.isCompactSummary \&\& o.origin#if (o \&\& o.type === 'user' \&\& !o.isSidechain \&\& o.origin#"
sabota "COORDENACAO só peer recusado" "  if (!ordem.length) throw new Error('transcript sem a semente" "s#  if (!ordem.length) throw#  if (!humanas.length \&\& !ordem.some(m => m.tipo === 'semente')) throw#"
# C1/I3 (revisão, 19/12): citação com "> " do texto que não é do humano; corte só entre mensagens inteiras.
sabota "COORDENACAO peer sem citação" "    if (m.tipo === 'peer') return { tipo: m.tipo, rotulo: ROTULO_PEER + hora(m.ms), texto: m.texto, citado: true };" "s#rotulo: ROTULO_PEER + hora(m.ms), texto: m.texto, citado: true#rotulo: ROTULO_PEER + hora(m.ms), texto: m.texto, citado: false#"
sabota "COORDENACAO semente sem citação" "    if (m.tipo === 'semente') return { tipo: m.tipo, rotulo: ROTULO_SEMENTE, texto: m.texto, citado: true };" "s#rotulo: ROTULO_SEMENTE, texto: m.texto, citado: true#rotulo: ROTULO_SEMENTE, texto: m.texto, citado: false#"
sabota "COORDENACAO citação deixa linha vazia" "function citar(texto) { return String(texto).split('\\n').map(l => (l === '' ? '>' : '> ' + l)).join('\\n'); }" "s#(l === '' ? '>' : '> ' + l)#(l === '' ? '' : '> ' + l)#"
sabota "COORDENACAO corte no meio do texto (antigo)" "  return AVISO_CORTE + '\\n' + sel.filter(x => x !== null).join('\\n\\n');" "s#  return AVISO_CORTE + '\\\\n' + sel.filter(x => x !== null).join('\\\\n\\\\n');#  return AVISO_CORTE + '\\\\n' + txt.slice(txt.length - MAX_PEDIDO_SESSAO);#"
sabota "COORDENACAO corte de humana sozinha tira o rótulo" "    sel[iH] = t.length <= resto ? t : blocoCortado(blocos[iH], resto);" "s#    sel\\[iH\\] = t.length <= resto ? t : blocoCortado(blocos\\[iH\\], resto);#    sel[iH] = t.length <= resto ? t : t.slice(t.length - resto);#"
sabota "COORDENACAO corte mantém o começo da humana" "    const cauda = AVISO_INICIO + b.texto.slice(b.texto.length - k);" "s#b.texto.slice(b.texto.length - k)#b.texto.slice(0, k)#"
# HUMANAS MEIO TURNO (19/12): D1 o humano que digita com o agente trabalhando (attachment queued_command, commandMode
# "prompt", origin human) conta como humana: entra no pedido e destrava a escalada; queued de peer = outra sessão;
# sidechain/notificação/vazio nunca. D2 a pergunta é o último texto do agente com "?" antes da humana. D3 cabeçalho
# com horário UTC e commits do ramo (40 mais recentes, do mais antigo ao mais novo, assunto citado) ao revisor.
# (A regra 3 do prompt do revisor é conferida pelo texto, em balcao.test.js.)
sabota "HUMANAS MEIO TURNO queued humano ignorado" "      if (kind !== 'human' || a.commandMode !== 'prompt') continue;" "s#      if (kind !== 'human' || a.commandMode !== 'prompt') continue;#      continue;#"
sabota "HUMANAS MEIO TURNO queued humano não destrava" "      humanas.push({ texto: tq, ms, pergunta: agenteP || agente });" "s#      humanas.push({ texto: tq, ms, pergunta: agenteP || agente });#      ;#"
sabota "HUMANAS MEIO TURNO queued aceita qualquer commandMode" "      if (kind !== 'human' || a.commandMode !== 'prompt') continue;" "s#      if (kind !== 'human' || a.commandMode !== 'prompt') continue;#      if (kind !== 'human') continue;#"
sabota "HUMANAS MEIO TURNO queued de sidechain conta" "    if (o && o.type === 'attachment' && !o.isSidechain && o.attachment" "s#    if (o \&\& o.type === 'attachment' \&\& !o.isSidechain \&\& o.attachment#    if (o \&\& o.type === 'attachment' \&\& o.attachment#"
sabota "HUMANAS MEIO TURNO queued vazio entra" "      if (!tq) continue;" "/      if (!tq) continue;/d"
sabota "HUMANAS MEIO TURNO queued de peer fora do pedido" "      if (kind === 'peer') { ordem.push({ tipo: 'peer', texto: tq, ms }); continue; }" "s#      if (kind === 'peer') { ordem.push({ tipo: 'peer', texto: tq, ms }); continue; }#      if (kind === 'peer') continue;#"
sabota "HUMANAS MEIO TURNO queued de peer como humana" "      if (kind === 'peer') { ordem.push({ tipo: 'peer', texto: tq, ms }); continue; }" "s#      if (kind === 'peer') { ordem.push({ tipo: 'peer', texto: tq, ms }); continue; }#      if (kind === 'peer') { ordem.push({ tipo: 'humana', texto: tq, ms }); humanas.push({ texto: tq, ms, pergunta: null }); continue; }#"
sabota "HUMANAS MEIO TURNO pergunta perde o texto com ?" "      if (ta && ta.includes('?')) agenteP = agente;" "/      if (ta \&\& ta.includes('?')) agenteP = agente;/d"
sabota "HUMANAS MEIO TURNO cabeçalho sem horário" "  const hora = ms => Number.isFinite(ms) ? ' (' + horaUtc(ms) + ')' : '';" "s#  const hora = ms => Number.isFinite(ms) ? ' (' + horaUtc(ms) + ')' : '';#  const hora = ms => '';#"
sabota "HUMANAS MEIO TURNO outra sessão sem horário" "rotulo: ROTULO_PEER + hora(m.ms), texto" "s#rotulo: ROTULO_PEER + hora(m.ms), texto#rotulo: ROTULO_PEER, texto#"
sabota "HUMANAS MEIO TURNO horário fora do UTC" "const horaUtc = ms => { const d = new Date(ms).toISOString();" "s#const horaUtc = ms => { const d = new Date(ms).toISOString();#const horaUtc = ms => { const d = new Date(ms + 3600000).toISOString();#"
sabota "HUMANAS MEIO TURNO commits sem limite de 40" "git('log', '-n', '40', '--reverse'" "s#git('log', '-n', '40', '--reverse'#git('log', '-n', '400', '--reverse'#"
sabota "HUMANAS MEIO TURNO commits do mais novo ao mais antigo" "git('log', '-n', '40', '--reverse'" "s#git('log', '-n', '40', '--reverse'#git('log', '-n', '40'#"
sabota "HUMANAS MEIO TURNO commits incluem o alvo" "'refs/heads/' + cfgAlvo() + '..HEAD', '--'" "s#'refs/heads/' + cfgAlvo() + '..HEAD', '--'#'HEAD', '--'#"
sabota "HUMANAS MEIO TURNO assunto do commit sem citação" "    return (Number.isFinite(ms) ? horaUtc(ms) : '?') + ' ' + sha + ' > ' + resto.join('\\t');" "s#' + sha + ' > ' + resto#' + sha + ' ' + resto#"
sabota "HUMANAS MEIO TURNO commits fora do pedido" "    const pedido = montarPedidoPlano({ sistema, pedidoSessao, plano: conteudo, planoMestre, commits: commitsDoRamo() });" "s#, commits: commitsDoRamo() });# });#"
sabota_revp "HUMANAS MEIO TURNO commits dentro das etiquetas" "    ...(commits ? ['## Commits deste ramo (do mais antigo ao mais recente, gerado pelo balcão)', commits, ''] : [])," "s#\['.. Commits deste ramo (do mais antigo ao mais recente, gerado pelo balcão)', commits, ''\]#[blocoNaoConfiavel(nonce, commits), '']#"
# I2 (18/12): cadeia RED → RED(corrige) → GREEN no entregar (mordida = entregar.test.js falha).
sabota_entr "MUDAR PROVA entregar cadeia corrige quebrada (corrige não reconhecido)" "  const corrige = n >= 5 && RE_CORRIGE.test(linhas[2] || '');" "s#  const corrige = n >= 5 \&\& RE_CORRIGE.test(linhas\[2\] || '');#  const corrige = false;#"
sabota_entr "MUDAR PROVA entregar corrige aceita Muda-teste diferente do RED pendente" "if (JSON.stringify(mudas.slice(0, doPend)) !== JSON.stringify(st.pend.mudas)) estranho(" "s#if (JSON.stringify(mudas.slice(0, doPend)) !== JSON.stringify(st.pend.mudas)) estranho(#if (false) estranho(#"
sabota_entr "MUDAR PROVA entregar corrige de outro teste aceito" "if (!st.pend || st.pend.teste !== teste) estranho('corrige sem RED pendente" "s#if (!st.pend || st.pend.teste !== teste) estranho('corrige sem#if (!st.pend) estranho('corrige sem#"
sabota_entr "MUDAR PROVA entregar corrige toca outro arquivo" "if (!mudou.length || mudou.some(x => x.status !== 'M' || !permitidos.includes(x.caminho))) estranho('RED corrigido" "s#if (!mudou.length || mudou.some(x => x.status !== 'M' || !permitidos.includes(x.caminho))) estranho('RED corrigido#if (false) estranho('RED corrigido#"

# TAG_CRLF: arquivo todo CRLF + conteúdo LF ⇒ grava CRLF; LF, misto, novo ou conteúdo com \r ⇒ como veio.
sabota "CRLF nunca converte" "  return crlf > 0 && crlf === lf ? conteudo.replace" "s#  return crlf > 0 \&\& crlf === lf ? #  return false ? #"
sabota "CRLF misto vira CRLF" "  return crlf > 0 && crlf === lf ? conteudo.replace" "s#crlf > 0 \&\& crlf === lf ? #crlf > 0 ? #"
sabota "CRLF converte conteudo que ja tem CR" "  if (conteudo.includes('\\r')) return conteudo;" "s#  if (conteudo.includes(#  if (false \&\& conteudo.includes(#"
# TAG_CRLF2: cada chamada de quebrasDoDisco, sozinha (o RED corrigido e o plano reenviado em LF sobre arquivo CRLF),
# e a leitura do plano por linhas (secoesDoPlano) que tem de aceitar CRLF: senão o plano aprovado fica sem passos.
sabota "CRLF plano sem quebrasDoDisco" "  conteudo = quebrasDoDisco(abs, conteudo);" 's#^  conteudo = quebrasDoDisco(abs, conteudo);$#  conteudo = conteudo;#'
sabota "CRLF red sem quebrasDoDisco" "  conteudo = quebrasDoDisco(abs, conteudo); // antes do hash do commit RED" "s#  conteudo = quebrasDoDisco(abs, conteudo); // antes#  conteudo = conteudo; // antes#"
sabota "CRLF outros sem quebrasDoDisco" "  for (const e of extras) e.conteudo = quebrasDoDisco(e.abs, e.conteudo);" "s#  for (const e of extras) e.conteudo = quebrasDoDisco(e.abs, e.conteudo);#  // sem quebras nos outros#"
sabota "CRLF plano lido so por LF" 'conteudo.split(/\r?\n/)) { // CRLF: plano' 's#conteudo.split(/\\r?\\n/)) { // CRLF: plano#conteudo.split(/\\n/)) { // CRLF: plano#'
# MUDATESTE PENDENTE (18/12): com RED pendente na cópia de ajudante, o plano só pode ser o vigente (aprovado, byte a byte)
# com "muda-teste:" (e motivo) acrescentado no fim da linha de um passo, e passa pelo revisor (o "sim" do humano); o
# corrige aceita em "outros" só os muda-teste do MESMO passo do RED pendente, cada um falhando no código atual, nas quebras
# do disco e com a linha Muda-teste; o entregar aceita o corrige que acrescenta Muda-teste (sha = blob do pai).
sabota "MUDATESTE PENDENTE aceita qualquer plano com RED pendente na cópia" "function planoSoAcrescentaMudaTeste(vigente, novo, rel, sessao) {" "s#^function planoSoAcrescentaMudaTeste(vigente, novo, rel, sessao) {#function planoSoAcrescentaMudaTeste(vigente, novo, rel, sessao) { return '';#"
sabota "MUDATESTE PENDENTE plano mexido no disco vale como vigente" " || par.plano_sha256 !== sha256(vigente)) {" "s# || par.plano_sha256 !== sha256(vigente)) {#) {#"
sabota "MUDATESTE PENDENTE muda-teste fora dos Passos aceito" "if (secao !== 'Passos' || " "s#if (secao !== 'Passos' || !/.*/.test(v0) || cr#if (cr#"
sabota "MUDATESTE PENDENTE tirar muda-teste aprovado aceito" "    if (v === n) continue;" "s#^    if (v === n) continue;#    if (v === n || v.startsWith(n)) continue;#"
sabota "MUDATESTE PENDENTE teste: acrescentado junto aceito" "ganhou um \"teste:\" (só" "/ganhou um \"teste:\"/s#^    if (#    if (false \&\& #"
sabota "MUDATESTE PENDENTE muda-teste sem motivo aceito" "acrescenta \"muda-teste:\" sem o motivo';" "/sem o motivo';/s#^    if (#    if (false \&\& #"
sabota "MUDATESTE PENDENTE dispensa o sim humano (pula o revisor)" "  const naoAprovado = await revisarPlano(conteudo, ctx);" "s#^  const naoAprovado = await revisarPlano(conteudo, ctx);#  const naoAprovado = pendCopia ? null : await revisarPlano(conteudo, ctx);#"
sabota "MUDATESTE PENDENTE corrige aceita muda-teste de outro passo" "    const velho = decl.includes(e.alvo) ? testeAprovado(e.alvo) : null;" "s#const velho = decl.includes(e.alvo) ? testeAprovado(e.alvo) : null;#const velho = [].concat(...Object.values(plano \&\& plano.mudancas || {})).includes(e.alvo) ? testeAprovado(e.alvo) : null;#"
sabota "MUDATESTE PENDENTE corrige aceita outros não declarados" "    const velho = decl.includes(e.alvo) ? testeAprovado(e.alvo) : null;" "s#const velho = decl.includes(e.alvo) ? testeAprovado(e.alvo) : null;#const velho = testeAprovado(e.alvo);#"
sabota "MUDATESTE PENDENTE outro novo do corrige sem a linha Muda-teste" "    mudas.push({ arquivo: e.alvo, anterior: sha256(velho) });" "s#^    mudas.push({ arquivo: e.alvo, anterior: sha256(velho) });##"
sabota "MUDATESTE PENDENTE outros do corrige não precisam falhar" "    const ro = await comoBalcao(comandoTeste(e.alvo));" "s#^    const ro = await comoBalcao(comandoTeste(e.alvo));#    if (corrigindo) continue; const ro = await comoBalcao(comandoTeste(e.alvo));#"
sabota "MUDATESTE PENDENTE RED corrigido que passa aceito" "  if (!porAssercao && !moduloNovo) {" "s#^  if (!porAssercao \&\& !moduloNovo) {#  if (!corrigindo \&\& !porAssercao \&\& !moduloNovo) {#"
sabota "MUDATESTE PENDENTE outros do corrige sem quebrasDoDisco" "  for (const e of extras) e.conteudo = quebrasDoDisco(e.abs, e.conteudo);" "s#^  for (const e of extras) e.conteudo = quebrasDoDisco(e.abs, e.conteudo);#  for (const e of extras) if (!corrigindo) e.conteudo = quebrasDoDisco(e.abs, e.conteudo);#"
# MUDA TESTE PASSA (19/12, caso real do estoque): no RED, a prova aprovada declarada "muda-teste:" no passo do plano
# aprovado ATUAL (com conteúdo diferente da aprovada) pode PASSAR no código atual; erro de carga continua recusado e
# "outros" fora da declaração continua tendo de falhar. No GREEN, cada versão APROVADA antiga (achada na cadeia de REDs)
# tem de FALHAR POR ASSERÇÃO com o código novo, e o arquivo volta ao RED. Uma sabotagem por regra.
sabota "MUDA TESTE PASSA GREEN não exige a antiga falhar" "    for (const l of mudaTesteDoCommit(pend.red)) {" "s#^    for (const l of mudaTesteDoCommit(pend.red)) {#    for (const l of []) {#"
sabota "MUDA TESTE PASSA antiga falhando por sintaxe conta como falha" "      if (!(rv.codigo !== 0 && falhaDeTeste(rv.saida))) {" "s#^      if (!(rv.codigo !== 0 \&\& falhaDeTeste(rv.saida))) {#      if (!(rv.codigo !== 0)) {#"
sabota "MUDA TESTE PASSA alívio vale para arquivo não declarado" "    if (ro.codigo === 0 && decl.includes(e.alvo) && linhaMuda && linhaMuda.anterior !== sha256(e.conteudo)) {" "s#^    if (ro.codigo === 0 \&\& decl.includes(e.alvo) \&\& linhaMuda#    if (ro.codigo === 0 \&\& linhaMuda#"
sabota "MUDA TESTE PASSA libera qualquer outros que passa" "    if (ro.codigo === 0 && decl.includes(e.alvo) && linhaMuda && linhaMuda.anterior !== sha256(e.conteudo)) {" "s#^    if (ro.codigo === 0 \&\& decl.includes(e.alvo) \&\& linhaMuda \&\& linhaMuda.anterior !== sha256(e.conteudo)) {#    if (ro.codigo === 0) {#"
sabota "MUDA TESTE PASSA alívio para outros igual à aprovada" "    if (ro.codigo === 0 && decl.includes(e.alvo) && linhaMuda && linhaMuda.anterior !== sha256(e.conteudo)) {" "s# \&\& linhaMuda.anterior !== sha256(e.conteudo)) {#) {#"
sabota "MUDA TESTE PASSA alívio aceita erro de carga" "    if (ro.codigo === 0 && decl.includes(e.alvo) && linhaMuda && linhaMuda.anterior !== sha256(e.conteudo)) {" "s#^    if (ro.codigo === 0 \&\& decl#    if (decl#"
sabota "MUDA TESTE PASSA GREEN acha a antiga só no último commit" "  let cs; try { cs = git('rev-list', '--max-count=64', red, '--', l.arquivo)" "s#'--max-count=64', red#'--max-count=1', red#"
sabota "MUDA TESTE PASSA GREEN não devolve a prova ao RED" "      try { rv = await comoBalcao(comandoTeste(l.arquivo)); } finally { git('checkout', '-q', 'HEAD', '--', l.arquivo); }" "s#} finally { git('checkout', '-q', 'HEAD', '--', l.arquivo); }#} finally { }#"
sabota_entr "MUDATESTE PENDENTE entregar recusa Muda-teste novo no corrige" "if (JSON.stringify(mudas.slice(0, doPend)) !== JSON.stringify(st.pend.mudas))" "s#if (JSON.stringify(mudas.slice(0, doPend)) !== JSON.stringify(st.pend.mudas))#if (JSON.stringify(mudas) !== JSON.stringify(st.pend.mudas))#"
sabota_entr "MUDATESTE PENDENTE entregar aceita sha anterior errado no Muda-teste novo" "estranho('Muda-teste novo na correção de ' + x.arquivo" "/Muda-teste novo na correção de/s#if (crypto#if (false \&\& crypto#"
sabota_entr "MUDATESTE PENDENTE entregar aceita Muda-teste novo inválido" "if (x.arquivo === teste || vistas.has(x.arquivo) || deps.testeSeguro(x.arquivo) !== x.arquivo || !mudou.some(y => y.caminho === x.arquivo)) {" "s#if (x.arquivo === teste || vistas.has(x.arquivo) || deps.testeSeguro(x.arquivo) !== x.arquivo || !mudou.some(y => y.caminho === x.arquivo)) {#if (false) {#"

# NOME PROIBIDO (23/12): o GREEN não grava configuração que o npm, o git, o Claude ou o GitHub executam.
sabota "NOME PROIBIDO não confere (RED, cobertura e GREEN)" "  if (nomeProibido(alvo)) return msgNomeProibido(alvo);" "s#  if (nomeProibido(alvo)) return msgNomeProibido(alvo);#  ;#"
# A lista e a conta moram no entregar.js (uma fonte para os dois lados): mordidas pelo balcao.test.js e pelo entregar.test.js.
sabota_entrbal "NOME PROIBIDO só na caixa exata" "PROIBIDOS.some(n => n.toLowerCase() === parte.toLowerCase())" "s#PROIBIDOS.some(n => n.toLowerCase() === parte.toLowerCase())#PROIBIDOS.some(n => n === parte)#"
sabota_entrbal "NOME PROIBIDO só confere a ponta do caminho" "caminho => caminho.split('/').some(parte => PROIBIDOS" "s#caminho => caminho.split('/').some(parte => PROIBIDOS#caminho => caminho.split('/').slice(-1).some(parte => PROIBIDOS#"
sabota_entrbal "NOME PROIBIDO família sem .npmrc" "'package-lock.json', '.npmrc']); // os PROIBIDOS do validador" "s#'package-lock.json', '.npmrc'\]); // os PROIBIDOS#'package-lock.json']); // os PROIBIDOS#"
sabota_entrbal "NOME PROIBIDO sem os nomes do git e da sessão" "const PROIBIDOS = [...LIVRES_RESERVADOS, '.gitattributes'," "s#^const PROIBIDOS = \[\.\.\.LIVRES_RESERVADOS, .*#const PROIBIDOS = [...LIVRES_RESERVADOS];#"
sabota_entr "NOME PROIBIDO entregar não confere o GREEN" "if (arqs.some(nomeProibido)) estranho(" "s#if (arqs.some(nomeProibido)) estranho(#if (false) estranho(#"

# GREEN POR LINK (23/12): link simbólico versionado em qualquer parte do caminho do GREEN é recusado antes de gravar.
sabota "LINK não confere (RED, cobertura e GREEN)" "  if (link) return msgLink(alvo, link);" "s#  if (link) return msgLink(alvo, link);#  ;#"
sabota "GREEN LINK só olha a ponta do caminho" "for (let i = 1; i <= partes.length; i++) {" "s#for (let i = 1; i <= partes.length; i++) {#for (let i = partes.length; i <= partes.length; i++) {#"
sabota "GREEN LINK não olha a ponta do caminho" "for (let i = 1; i <= partes.length; i++) {" "s#for (let i = 1; i <= partes.length; i++) {#for (let i = 1; i < partes.length; i++) {#"
sabota "GREEN LINK segue o link (stat)" "st = fs.lstatSync(path.join(raiz(), p));" "s#st = fs.lstatSync(path.join(raiz(), p));#st = fs.statSync(path.join(raiz(), p));#"

# NOME COM CONTROLE (23/12): nome com quebra de linha forjava linha no corpo do commit do RED.
sabota "CONTROLE caminhoSeguro aceita caractere de controle" "  if (RE_CONTROLE.test(arquivo)) return null;" "s#  if (RE_CONTROLE.test(arquivo)) return null;#  ;#"
sabota "CONTROLE só recusa ASCII (passa U+0085, U+2028 e U+2029)" 'const RE_CONTROLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;' 's#^const RE_CONTROLE = .*#const RE_CONTROLE = /[\\x00-\\x1f\\x7f]/;#'
sabota "CONTROLE só recusa a quebra de linha" 'const RE_CONTROLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;' 's#^const RE_CONTROLE = .*#const RE_CONTROLE = /[\\r\\n\\u2028\\u2029]/;#'
sabota "CONTROLE teste fresco pula o teste de nome ruim" "      if (naoRoda) return { comando, rc: 1," "s#      if (naoRoda) return {#      if (false) return {#"

# REVISÃO FINAL VÊ TUDO (23/12): byte NUL não esconde conteúdo do revisor final, e binário grande fora das pastas da config não derruba o pedido.
sabota "REVISAO FINAL diff do código sem --text" "    diff: git('diff', '--text', base, head, '--', ...codigo), arquivos," "s#    diff: git('diff', '--text', base,#    diff: git('diff', base,#"
sabota "REVISAO FINAL diff dos testes sem --text" "    teste: git('diff', '--text', base, head, '--', cfgPastas().testes)," "s#    teste: git('diff', '--text', base,#    teste: git('diff', base,#"
sabota "REVISAO FINAL diff da árvore inteira" "    diff: git('diff', '--text', base, head, '--', ...codigo), arquivos," "s#    diff: git('diff', '--text', base, head, '--', ...codigo),#    diff: git('diff', '--text', base, head),#"

# IGNORADO PELO GIT (23/12): a limpeza nunca apaga arquivo ignorado, e RED, apoio, cobertura e GREEN recusam caminho ignorado antes de gravar.
sabota "IGNORADO limpeza apaga ignorado das pastas da config (-x)" "git('clean', '-fdq', '--', ...pastasGravaveis());" "s#git('clean', '-fdq', '--'#git('clean', '-fdqx', '--'#"
sabota "CAMINHO RED não confere o teste principal" "  if (erroDoAlvo) return recusa(erroDoAlvo);" "s#  if (erroDoAlvo) return recusa(erroDoAlvo);#  ;#"
sabota "CAMINHO RED não confere os testes de outros" "const erro = teste ? erroDoCaminho(a) : erroDoApoio(a, alvo);" "s#const erro = teste ? erroDoCaminho(a) : erroDoApoio(a, alvo);#const erro = teste ? null : erroDoApoio(a, alvo);#"
sabota "CAMINHO cobertura não confere" "  if (erroDaCobertura) return recusa(erroDaCobertura);" "s#  if (erroDaCobertura) return recusa(erroDaCobertura);#  ;#"
sabota "CAMINHO GREEN não confere" "    const erro = erroDoCaminho(alvo);" "s#    const erro = erroDoCaminho(alvo);#    const erro = null;#"
sabota "IGNORADO ninguém recusa caminho ignorado" "  return ignoradoPeloGit(alvo) ? msgIgnorado(alvo) : null;" "s#  return ignoradoPeloGit(alvo) ? msgIgnorado(alvo) : null;#  return null;#"
sabota "IGNORADO recusa o já versionado" "  if (git('--literal-pathspecs', 'ls-files', '--', alvo)) return false;" "/  if (git('--literal-pathspecs', 'ls-files', '--', alvo)) return false;/d"
sabota "IGNORADO nome vale como curinga do versionado" "git('--literal-pathspecs', 'ls-files', '--', alvo)" "s#git('--literal-pathspecs', 'ls-files', '--', alvo)#git('ls-files', '--', alvo)#"

# APOIO DO RED (23/12): arquivo de apoio só na pasta própria do teste. A regra mora no entregar.js; uma sabotagem por pedaço dela.
sabota_entr "APOIO REGRA aceita fora da pasta própria" "!caminho.startsWith(pasta)) return 'o apoio de '" "s#!caminho\\.startsWith(pasta)) return 'o apoio de '#false) return 'o apoio de '#"
sabota_entr "APOIO REGRA aceita subpasta no caminho" "  return nome.includes('/') ? pasta + ' não tem subpasta' : motivoNomeDeApoio(nome, testes);" "s#  return nome\\.includes('/') ? pasta + ' não tem subpasta' : motivoNomeDeApoio(nome, testes);#  return motivoNomeDeApoio(path.posix.basename(nome), testes);#"
sabota_entr "APOIO REGRA teste dentro de pasta de apoio tem pasta própria" "  if (emPastaDeApoio(teste)) return" "s#  if (emPastaDeApoio(teste)) return#  if (false) return#"
sabota_entr "APOIO REGRA aceita qualquer extensão" "\\.(js|mjs|cjs|json|sql|txt|csv|xml|html)\$/" "s#\\\\\\.(js|mjs|cjs|json|sql|txt|csv|xml|html)\\\$/#\\\\.[A-Za-z]+\$/#"
sabota_entr "APOIO REGRA aceita outro ponto no nome" "const RE_ARQ_APOIO = /^[A-Za-z0-9_-]+" "s#const RE_ARQ_APOIO = /\\^\\[A-Za-z0-9_-\\]+#const RE_ARQ_APOIO = /^[A-Za-z0-9_.-]+#"
sabota_entr "APOIO REGRA aceita nome proibido" "  if (nomeProibido(nome)) return 'nome proibido';" "s#  if (nomeProibido(nome)) return 'nome proibido';#  ;#"
sabota_entr "APOIO REGRA aceita o padrão de teste" "  if (nome.toLowerCase().endsWith(testes.sufixo.toLowerCase())) return 'segue" "s#  if (nome\\.toLowerCase()\\.endsWith(testes\\.sufixo\\.toLowerCase())) return 'segue#  if (false) return 'segue#"
sabota_entr "APOIO REGRA aceita index" "  return /^index\\./i.test(nome) ?" "s#  return /\\^index\\\\\\./i\\.test(nome) ?#  return false ?#"
sabota_entr "APOIO REGRA index só em minúsculas" "/^index\\./i.test(nome)" "s#/\\^index\\\\\\./i\\.test(nome)#/^index\\\\./.test(nome)#"
sabota_entr "APOIO REGRA árvore aceita dois de mesmo nome" "    if (vistos.has(chave)) return" "s#    if (vistos\\.has(chave)) return#    if (false) return#"
sabota_entr "APOIO REGRA árvore diferencia maiúsculas" "nome.split('.')[0]).toLowerCase();" "s#nome\\.split('\\.')\\[0\\])\\.toLowerCase();#nome.split('.')[0]);#"
sabota_entr "APOIO REGRA árvore aceita link e executável" "    if (modo !== '100644') return" "s#    if (modo !== '100644') return#    if (false) return#"
sabota_entr "APOIO REGRA árvore aceita subpasta e pasta que é link" "    if (k !== partes.length - 2) return" "s#    if (k !== partes\\.length - 2) return#    if (k !== partes.length - 2) continue; if (false) return#"
sabota_entr "APOIO REGRA árvore não confere o nome" "    if (motivo) return caminho + ': ' + motivo;" "s#    if (motivo) return caminho + ': ' + motivo;#    ;#"
sabota "APOIO RED não confere a regra" "  if (motivo) return 'fora_do_escopo - '" "s#  if (motivo) return 'fora_do_escopo - '#  if (false) return 'fora_do_escopo - '#"
sabota "APOIO RED não confere link nem ignorado" "  const erro = erroDoCaminho(arquivo);" "s#  const erro = erroDoCaminho(arquivo);#  const erro = null;#"
sabota "APOIO RED muda apoio que já existe" "  if (temHead() && git('ls-tree', 'HEAD', '--', arquivo).trim())" "s#  if (temHead() && git('ls-tree', 'HEAD', '--', arquivo)\\.trim())#  if (false)#"
sabota "APOIO RED não confere a árvore com os apoios novos" "  if (repetido) return recusa('apoio_repetido" "s#  if (repetido) return recusa('apoio_repetido#  if (false) return recusa('apoio_repetido#"
sabota "APOIO RED confere os apoios novos sem os do HEAD" "motivoArvoreDeApoio(git, 'HEAD', testesDaConfig(), apoios) : null" "s#motivoArvoreDeApoio(git, 'HEAD', testesDaConfig(), apoios) : null#motivoArvoreDeApoio(() => '', 'HEAD', testesDaConfig(), apoios) : null#"
sabota "APOIO teste gravado em pasta de apoio" "  return alvo && !emPastaDeApoio(alvo) ? alvo : null;" "s#  return alvo && !emPastaDeApoio(alvo) ? alvo : null;#  return alvo;#"
sabota "APOIO RED apoio fica fora do commit" "  git('add', '--', alvo, ...extras.map(e => e.alvo));" "s#  git('add', '--', alvo, \\.\\.\\.extras\\.map(e => e\\.alvo));#  git('add', '--', alvo, ...extras.filter(e => !e.apoio).map(e => e.alvo));#"
sabota "APOIO RED recusado não limpa o disco" "  const restaurar = restaurarSrcTests;" "s#  const restaurar = restaurarSrcTests;#  const restaurar = () => {};#"
sabota "APOIO RED exceção no meio deixa arquivo no disco" "if (c.desfazerRed) c.desfazerRed(); throw e;" "s#if (c\\.desfazerRed) c\\.desfazerRed(); throw e;#throw e;#"
sabota "APOIO RED corrige perde os apoios do RED anterior" "(corrigindo ? apoiosDoCommit(pend.red) : [])" "s#(corrigindo ? apoiosDoCommit(pend\\.red) : \\[\\])#([])#"
sabota "APOIO juntar não confere a árvore juntada" "  if (apoioRuim) { desfaz(); return" "s#  if (apoioRuim) { desfaz(); return#  if (false) { desfaz(); return#"
sabota "APOIO juntar recusado deixa o merge na RAIZ" "  if (apoioRuim) { desfaz(); return" "s#  if (apoioRuim) { desfaz(); return#  if (apoioRuim) { return#"
sabota "APOIO GREEN não confere o apoio antes de rodar" "  if (apoioMexido()) return recusa(" "s#^  if (apoioMexido()) return recusa(#  if (false) return recusa(#"
sabota "APOIO GREEN não confere o apoio depois de rodar" "    if (apoioMexido()) return falhouTeste(" "s#    if (apoioMexido()) return falhouTeste(#    if (false) return falhouTeste(#"
sabota "APOIO GREEN não confere o apoio na prova antiga" "      if (apoioMexido()) return recusa(" "s#      if (apoioMexido()) return recusa(#      if (false) return recusa(#"
sabota "APOIO GREEN revisor não vê os apoios" "pend.teste)) + apoios.join('')" "s#pend\\.teste)) + apoios\\.join('')#pend.teste))#"
# APOIO DO RED na ENTREGA (23/12): a condição 7 confere a linha "Apoio:", os arquivos do commit e a árvore final.
sabota_entr "APOIO ENTREGA não confere a regra" "    if (motivo) estranho(a + ' não serve de apoio: '" "s#    if (motivo) estranho(a + ' não serve de apoio: '#    if (false) estranho(a + ' não serve de apoio: '#"
sabota_entr "APOIO ENTREGA linha sem arquivo novo aceita" "    if (!mudou.some(x => x.caminho === a && x.status === 'A')) estranho(" "s#    if (!mudou\\.some(x => x\\.caminho === a && x\\.status === 'A')) estranho(#    if (false) estranho(#"
sabota_entr "APOIO ENTREGA apoio que já existia aceito" "    if (!mudou.some(x => x.caminho === a && x.status === 'A')) estranho(" "s#    if (!mudou\\.some(x => x\\.caminho === a && x\\.status === 'A')) estranho(#    if (!mudou.some(x => x.caminho === a)) estranho(#"
sabota_entr "APOIO ENTREGA linha repetida aceita" "  if (new Set(nomes).size !== nomes.length) estranho(" "s#  if (new Set(nomes)\\.size !== nomes\\.length) estranho(#  if (false) estranho(#"
sabota_entr "APOIO ENTREGA link ou executável aceito" "    if (!deps.git('ls-tree', c, '--', a).startsWith('100644 blob ')) estranho(" "s#    if (!deps\\.git('ls-tree', c, '--', a)\\.startsWith('100644 blob ')) estranho(#    if (false) estranho(#"
sabota_entr "APOIO ENTREGA sha256 da linha não conferido" "c + ':' + a)).digest('hex') !== hash) estranho(" "s#c + ':' + a))\\.digest('hex') !== hash) estranho(#c + ':' + a)).digest('hex') === '') estranho(#"
sabota_entr "APOIO ENTREGA arquivo sem linha aceito" "  return mudou.filter(x => !nomes.includes(x.caminho));" "s#  return mudou\\.filter(x => !nomes\\.includes(x\\.caminho));#  return mudou.filter(x => !x.caminho.includes('.apoio/'));#"
sabota_entr "APOIO ENTREGA corrige perde a linha do apoio pendente" "  if (JSON.stringify(apoios.slice(0, doPend.length)) !== JSON.stringify(doPend)) estranho(" "s#  if (JSON\\.stringify(apoios\\.slice(0, doPend\\.length)) !== JSON\\.stringify(doPend)) estranho(#  if (false) estranho(#"
sabota_entr "APOIO ENTREGA linha Apoio mal formada" "const RE_APOIO = /^Apoio: (\\S+) sha256=([0-9a-f]{64})\$/;" "s#const RE_APOIO = /\\^Apoio: (\\\\S+) sha256=(\\[0-9a-f\\]{64})\\\$/;#const RE_APOIO = /^Apoio: (\\\\S+) sha256=([0-9a-f]{63,64})/;#"
sabota_entr "APOIO ENTREGA linha Apoio depois do Passo" "  const resto = corpo.slice(a);" "s#  const resto = corpo\\.slice(a);#  const resto = corpo.slice(a).filter(l => !RE_APOIO.test(l));#"
sabota_entr "APOIO ENTREGA não confere a árvore final" "  if (motivo) recusa('commit_estranho', head + ' (pasta" "s#  if (motivo) recusa('commit_estranho', head + ' (pasta#  if (false) recusa('commit_estranho', head + ' (pasta#"

# PORTA-CURTO: o nome curto da Skill (Superpowers como skill gerenciada em /etc/claude-code/.claude/skills) só vale
# com SKILL.md e superpowers-skills.sha256 de root, sem escrita de grupo/outros, e o sha256 batendo, e com o diretório
# base anunciado para o tool_use sendo o da gerenciada, e com a raiz e cada diretório até <x> de root, sem escrita de
# grupo/outros e sem link simbólico.
sabota_pask "PORTA-CURTO ignora o diretório base" "  if (!Array.isArray(opts.bases) || !opts.bases.length" "s#  if (!Array.isArray(opts.bases) || !opts.bases.length.*#  // (diretório base ignorado)#"
sabota_pask "PORTA-CURTO não confere os diretórios da cadeia" "  if (!cadeia.every(dirDeRoot)) return false" "s#  if (!cadeia.every(dirDeRoot)) return false#  // (cadeia não conferida)#"
sabota_pask "PORTA-CURTO aceita diretório da cadeia por link simbólico" "    const st = fs.lstatSync(dir)" "s#    const st = fs.lstatSync(dir)#    const st = fs.statSync(dir)#"
sabota_pask "PORTA-CURTO aceita curto sem conferir hash" "  if (!lista) return false" "s#  if (!lista) return false#  return !!md#"
sabota_pask "PORTA-CURTO aceita curto sem conferir dono/modo" "if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022) !== 0 || st.size > MAX) return null" "s#if (!st.isFile() || st.uid !== 0 || (st.mode \& 0o022) !== 0 || st.size > MAX) return null#if (!st.isFile() || st.size > MAX) return null#"
sabota_pask "PORTA-CURTO aceita qualquer nome curto" "  if (nomeUsado !== x || !NOME.test(x)) return false" "s#  if (nomeUsado !== x || !NOME.test(x)) return false#  if (!nomeUsado.includes(':')) return true#"

# JUNTAR PRINCIPAL (18/12, pedido do Ewerton): abrir_pr / estado_pr / juntar_principal. O ramo alvo só recebe com o
# Codex sem achados no SHA atual (três fontes, só o bot, inline por original_commit_id, todas as páginas) e a
# autorização literal do Ewerton (mensagem humana idêntica, posterior ao "sem achados", aprovação clara); o merge vai
# com o sha conferido. Mordida = balcao.test.js (provaJuntarPrincipal / provaGitHubReal) falha.
sabota "JUNTAR PRINCIPAL junta com achados do Codex" "  if (v.tipo === 'ACHADOS') return recusaS('codex_com_achados" "s#  if (v.tipo === 'ACHADOS') return recusaS('codex_com_achados#  if (false) return recusaS('codex_com_achados#"
sabota "JUNTAR PRINCIPAL junta com o Codex pendente" "  if (v.tipo !== 'SEM ACHADOS') return recusaS('codex_pendente" "s#  if (v.tipo !== 'SEM ACHADOS') return recusaS('codex_pendente#  if (false) return recusaS('codex_pendente#"
sabota "JUNTAR PRINCIPAL achado inline pelo commit_id (re-ancorado conta)" "c.original_commit_id !== cabeca" "s#c.original_commit_id !== cabeca#c.commit_id !== cabeca#"
sabota "JUNTAR PRINCIPAL lê só a 1ª página" "    itens.push(...lista);" "s#    itens.push(...lista);#    return itens.concat(lista);#"
sabota "JUNTAR PRINCIPAL sem-achados de SHA velho vale" "    if (!cabeca.startsWith(s)) {" "s#    if (!cabeca.startsWith(s)) {#    if (false) {#"
sabota "JUNTAR PRINCIPAL sem-achados vence achado do mesmo SHA" "  if (achados.length) return { tipo: 'ACHADOS', achados };" "s#  if (achados.length) return#  if (achados.length \&\& !semAchados.length) return#"
sabota "JUNTAR PRINCIPAL aceita quem imita o bot" "u.login === BOT_CODEX && u.type === 'Bot'" "s#u.login === BOT_CODEX && u.type === 'Bot'#u.login === BOT_CODEX#"
sabota "JUNTAR PRINCIPAL autorização sem conferir a conversa" "  const iguais = humanas.filter(h => h.texto === aut);" "s#  const iguais = humanas.filter(h => h.texto === aut);#  const iguais = [{ texto: aut, ms: Date.now() }];#"
sabota "JUNTAR PRINCIPAL autorização anterior ao Codex vale" "Number.isFinite(h.ms) && h.ms > v.ms" "s#Number.isFinite(h.ms) && h.ms > v.ms#Number.isFinite(h.ms)#"
sabota "JUNTAR PRINCIPAL autorização sem horário vale" "Number.isFinite(h.ms) && h.ms > v.ms" "s#Number.isFinite(h.ms) && h.ms > v.ms#!(h.ms <= v.ms)#"
sabota "JUNTAR PRINCIPAL sem regra de aprovação" "  if (semAprov) return recusaS(" "s#  if (semAprov) return recusaS(#  if (false) return recusaS(#"
sabota "JUNTAR PRINCIPAL aprovação por pedaço de palavra" "  const tem = w => new RegExp(" "s#  const tem = w => new RegExp(#  const tem = w => t.includes(w) || new RegExp(#"
sabota "JUNTAR PRINCIPAL pergunta vale como autorização" "  if (t.includes('?')) return" "s#  if (t.includes('?')) return#  if (false) return#"
sabota "JUNTAR PRINCIPAL negação ou condição vale" "  if (barrada) return" "s#  if (barrada) return#  if (false) return#"
sabota "JUNTAR PRINCIPAL sim genérico não basta" "  if (!(IMPERATIVO_AUTORIZACAO.some(tem) || consente && (citaJuntar || citaPr))) return" "s#  if (!(IMPERATIVO_AUTORIZACAO.some(tem) || consente \&\& (citaJuntar || citaPr))) return#  if (!(IMPERATIVO_AUTORIZACAO.some(tem) || consente)) return#"
sabota "JUNTAR PRINCIPAL nº do PR basta" "consente && (citaJuntar || citaPr)" "s#consente \&\& (citaJuntar || citaPr)#consente \&\& citaJuntar#"
sabota "JUNTAR PRINCIPAL outro PR vale" "  if (outro !== undefined) return" "s#  if (outro !== undefined) return#  if (false) return#"
sabota "JUNTAR PRINCIPAL mas solto vale" "'ainda', 'mas', 'porem', " "s#'ainda', 'mas', 'porem', #'ainda', #"
sabota "JUNTAR PRINCIPAL ressalva sem deploy ignorada" "  const t = bruto.replace(RESSALVA_AUTORIZACAO, '\$1');" "s#  const t = bruto.replace(RESSALVA_AUTORIZACAO, '\$1');#  const t = bruto;#"
sabota "JUNTAR PRINCIPAL autorização no mesmo ms do Codex vale" "Number.isFinite(h.ms) && h.ms > v.ms" "s#Number.isFinite(h.ms) \&\& h.ms > v.ms#Number.isFinite(h.ms) \&\& h.ms >= v.ms#"
sabota "JUNTAR PRINCIPAL merge squash" "arvore, '-p', ponta, '-p', H," "s#arvore, '-p', ponta, '-p', H,#arvore, '-p', ponta,#"
sabota "JUNTAR PRINCIPAL não confere a base do PR" "  if (!pr.base || pr.base.ref !== cfgAlvo()) return recusaS('pr_fora_do_alvo — o PR #' + pr.number + ' aponta" "s%  if (!pr.base || pr.base.ref !== cfgAlvo()) return recusaS('pr_fora_do_alvo — o PR #' + pr.number + ' aponta%  if (false) return recusaS('pr_fora_do_alvo — o PR #' + pr.number + ' aponta%"
sabota "JUNTAR PRINCIPAL não confere o HEAD local" "  if (H !== local) return recusaS(" "s#  if (H !== local) return#  if (false) return#"
sabota "JUNTAR PRINCIPAL título do PR com a menção" "title: semMencao('Sessão: ' + ramo)" "s#title: semMencao('Sessão: ' + ramo)#title: 'Sessão: ' + ramo#"
sabota "JUNTAR PRINCIPAL respostas com a menção" "const okS = t => ok(semMencao(t));" "s#const okS = t => ok(semMencao(t));#const okS = t => ok(t);#"
sabota "JUNTAR PRINCIPAL pedido de revisão com texto a mais" "const PEDIDO_REVISAO = MENCAO_CODEX + ' review';" "s#MENCAO_CODEX + ' review';#MENCAO_CODEX + ' review agora';#"
sabota "JUNTAR PRINCIPAL pedido repetido no mesmo SHA" "  if (!jaPedido) {" "s#  if (!jaPedido) {#  if (true) {#"
sabota "JUNTAR PRINCIPAL abre PR com a suíte vermelha" "  if (s.falhos.length) return recusaS('suite_falhou" "s#  if (s.falhos.length) return#  if (false) return#"
sabota "JUNTAR PRINCIPAL abre PR sem o enviar" "  if (remoto !== H) return recusaS('nao_enviado" "s#  if (remoto !== H) return#  if (false) return#"
sabota "JUNTAR PRINCIPAL abre PR fora de trabalho/*" "  if (!RE_TRABALHO.test(ramo)) return recusaS('fora_do_trabalho — o PR sai" "s#  if (!RE_TRABALHO.test(ramo)) return recusaS('fora_do_trabalho — o PR sai#  if (false) return recusaS('fora_do_trabalho — o PR sai#"
sabota "JUNTAR PRINCIPAL PR em rascunho" "draft: false });" "s#draft: false });#draft: true });#"
sabota "JUNTAR PRINCIPAL não registra o juntar" "  try { anotarPareceres('juntar_principal.jsonl', reg); }" "s#  try { anotarPareceres('juntar_principal.jsonl', reg); }#  try { }#"
sabota "JUNTAR PRINCIPAL injeção do GitHub sem a marca" "return modoTeste() && typeof github === 'function' ? github : githubReal;" "s#return modoTeste() && typeof github#return typeof github#"
sabota "JUNTAR PRINCIPAL ajudante junta no principal" "fn: juntarPrincipal, principal: true }" "s#fn: juntarPrincipal, principal: true }#fn: juntarPrincipal }#"
sabota "JUNTAR PRINCIPAL ajudante abre PR" "fn: abrirPr, principal: true }" "s#fn: abrirPr, principal: true }#fn: abrirPr }#"
sabota "JUNTAR PRINCIPAL cliente real sem o ambiente do enviar" "const r = await executarAssincrono(curl, args, { env: process.env," "s#executarAssincrono(curl, args, { env: process.env,#executarAssincrono(curl, args, { env: {},#"
sabota "JUNTAR PRINCIPAL sim curto sem pergunta vale" "  const fim = p.match(/\\?((?:" "s#  const fim = p.match(/\\\\?((?:#  const fim = p.match(/\\\\??((?:#"
sabota "JUNTAR PRINCIPAL sim curto a pergunta que cita outro PR vale" "  if (refsP.some(x => x !== numero)) return nao;" "s#  if (refsP.some(x => x !== numero)) return nao;#  if (false) return nao;#"
sabota "JUNTAR PRINCIPAL sim curto a pergunta sem juntar vale" ".test(ultima) || !new RegExp" "s#\.test(ultima) || !new RegExp#.test(ultima) \&\& false || !new RegExp#"
sabota "JUNTAR PRINCIPAL sim curto de peer ou notificação vale" "    if (!o.origin || o.origin.kind !== 'human') continue;" "s#o.origin.kind !== 'human') continue;#!['human', 'peer', 'task-notification'].includes(o.origin.kind)) continue;#"
sabota "JUNTAR PRINCIPAL sim curto separado da pergunta por outra humana vale" "    agente = null;" "s#    agente = null;#    ;#"
sabota "JUNTAR PRINCIPAL sim curto a pergunta anterior ao sem-achados vale" "Number.isFinite(pergunta.ms) && pergunta.ms > desdeMs" "s#Number.isFinite(pergunta.ms) \&\& pergunta.ms > desdeMs#Number.isFinite(pergunta.ms)#"
sabota "JUNTAR PRINCIPAL sim curto a pergunta sem o destino vale" "  if (!destinos.some(d => new RegExp" "s#  if (!destinos.some(d => new RegExp#  if (false \&\& !destinos.some(d => new RegExp#"
sabota "JUNTAR PRINCIPAL sim curto a pergunta negativa ou de espera vale" "  if (BARRA_AUTORIZACAO.some(temP)) return nao;" "s#  if (BARRA_AUTORIZACAO.some(temP)) return nao;#  if (false) return nao;#"
sabota "JUNTAR PRINCIPAL sim curto a pergunta com alternativa vale" "  if (temP('ou')) return nao;" "s#  if (temP('ou')) return nao;#  if (false) return nao;#"
sabota "JUNTAR PRINCIPAL sim curto aceita ver solto" "'manda', 'positivo'," "s#'manda', 'positivo',#'manda', 'ver', 'positivo',#"
sabota "JUNTAR PRINCIPAL sim curto aceita ir solto" "'segue', 'beleza'," "s#'segue', 'beleza',#'segue', 'ir', 'beleza',#"
sabota "JUNTAR PRINCIPAL sim curto sem os pares de consentimento" "const PARES_CURTO_AUTORIZACAO = ['manda ver'," "s#const PARES_CURTO_AUTORIZACAO = \[.*\];#const PARES_CURTO_AUTORIZACAO = [];#"
sabota "JUNTAR PRINCIPAL sim curto ignora os pares na conferencia" "CURTO_AUTORIZACAO.includes(w) || pares.includes(w)" "s#CURTO_AUTORIZACAO.includes(w) || pares.includes(w)#CURTO_AUTORIZACAO.includes(w)#"
sabota "JUNTAR PRINCIPAL sim curto sem o par por favor" "'pode ir', 'por favor', 'pode mandar', 'pode seguir', 'pode fazer', 'ta bom'];" "s#, 'por favor'##"
sabota "JUNTAR PRINCIPAL sim curto sem o par pode mandar" "'pode ir', 'por favor', 'pode mandar', 'pode seguir', 'pode fazer', 'ta bom'];" "s#, 'pode mandar'##"
sabota "JUNTAR PRINCIPAL sim curto sem o par pode seguir" "'pode ir', 'por favor', 'pode mandar', 'pode seguir', 'pode fazer', 'ta bom'];" "s#, 'pode seguir'##"
sabota "JUNTAR PRINCIPAL sim curto sem o par pode fazer" "'pode ir', 'por favor', 'pode mandar', 'pode seguir', 'pode fazer', 'ta bom'];" "s#, 'pode fazer'##"
sabota "JUNTAR PRINCIPAL sim curto sem o par ta bom" "'pode ir', 'por favor', 'pode mandar', 'pode seguir', 'pode fazer', 'ta bom'];" "s#, 'ta bom'##"
sabota "JUNTAR PRINCIPAL sim curto aceita qualquer coisa depois do ?" "|\\([^()?]{1,40}\\))*)\$/u);" "s#|\\\\(\[^()?\]{1,40}\\\\))\*)\\\$/u);#|\\\\(\[^()?\]{1,40}\\\\)|.)*)\$/u);#"
sabota "JUNTAR PRINCIPAL sim curto sem emoji depois do ?" "(?:\\s|\\p{Extended_Pictographic}|" "s#(?:\\\\s|\\\\p{Extended_Pictographic}|#(?:\\\\s|#"
sabota "JUNTAR PRINCIPAL sim curto sem parenteses depois do ?" "|\\([^()?]{1,40}\\))*)\$/u);" "s#|\\\\(\[^()?\]{1,40}\\\\))\*)\\\$/u);#)*)\$/u);#"
sabota "JUNTAR PRINCIPAL sim curto barreiras ignoram os parenteses" "test(ultima + ' ' + parenteses);" "s#test(ultima + ' ' + parenteses);#test(ultima);#"
sabota "JUNTAR PRINCIPAL sim curto titulo markdown conta como PR" "|[^#a-z0-9])#(\\d+)/g)]" "s~|\[^#a-z0-9\])#(\\\\d+)/g)\]~|[^a-z0-9])#+ ?(\\\\d+)/g)]~"
sabota "JUNTAR PRINCIPAL sim curto comentario #N conta como PR" "filter(m => !NAO_PR_ANTES.includes(m[1]))" "s#filter(m => !NAO_PR_ANTES.includes(m\[1\]))#filter(m => true)#"
sabota "JUNTAR PRINCIPAL sim curto #N isolado nao conta" "filter(m => !NAO_PR_ANTES.includes(m[1]))" "s#filter(m => !NAO_PR_ANTES.includes(m\[1\]))#filter(m => false)#"
sabota "JUNTAR PRINCIPAL sim curto sem limite de 40 caracteres" "  if (bruto.length > 40) return nao;" "s#  if (bruto.length > 40) return nao;#  if (false) return nao;#"
sabota "JUNTAR PRINCIPAL sim curto com qualquer palavra vale" "!palavras.every(w => CURTO_AUTORIZACAO.includes(w) || pares.includes(w))" "s#!palavras.every(w => CURTO_AUTORIZACAO.includes(w) || pares.includes(w))#!palavras.some(w => CURTO_AUTORIZACAO.includes(w) || pares.includes(w))#"
sabota "JUNTAR PRINCIPAL sim curto a pergunta que nao e a ultima frase vale" "  const ultima = corpo.slice(0, -1).split(" "s#  const ultima = corpo.slice(0, -1).split(/\[.!?\\\\n\]/).pop();#  const ultima = corpo;#"
sabota "JUNTAR PRINCIPAL sim curto a pergunta de ajudante vale" "    if (o && o.type === 'assistant' && !o.isSidechain && o.message) {" "s#o.type === 'assistant' \&\& !o.isSidechain \&\& o.message#o.type === 'assistant' \&\& o.message#"
sabota "JUNTAR PRINCIPAL sim curto a pergunta sem horario vale" "!(Number.isFinite(pergunta.ms) && pergunta.ms > desdeMs)" "s#!(Number.isFinite(pergunta.ms) \&\& pergunta.ms > desdeMs)#!(!Number.isFinite(pergunta.ms) || pergunta.ms > desdeMs)#"
# AUTORIZAÇÃO PRÉVIA (20/12, desenho 2026-12-20-publicar): lerAutorizacaoPrevia + juntar_principal. Uma por regra.
sabota "AUTORIZACAO PREVIA aceita texto que não é de mensagem humana" "  const iguais = humanas.filter(h => h.texto === aut);" "s#  const iguais = humanas.filter(h => h.texto === aut);#  if (lerAutorizacaoPrevia(aut, 'juntar').motivo === null \&\& !humanas.some(h => h.texto === aut)) humanas.push({ texto: aut, ms: 0, pergunta: null }); const iguais = humanas.filter(h => h.texto === aut);#"
sabota "AUTORIZACAO PREVIA condição desconhecida vale" "  codex: '(?:(?:so )?(?:quando|" "s#  codex: '(?:(?:so )?(?:quando|#  codex: '(?:quando o [a-z]+ [a-z]+|(?:so )?(?:quando|#"
sabota "AUTORIZACAO PREVIA ignora a condição merge" "if (!porquePrevia && p.condicoes.has('merge')) return" "s#if (!porquePrevia \&\& p.condicoes.has('merge')) return#if (false) return#"
sabota "AUTORIZACAO PREVIA veredito do leitor ignorado quando cita o Codex" "if (!porquePrevia && p.condicoes.has('codex')) previa" "s#if (!porquePrevia \&\& p.condicoes.has('codex')) previa#if (p.condicoes.has('codex')) previa#"
sabota "AUTORIZACAO PREVIA ressalva retirada mesmo excluindo a ação" "A.verbos.includes(objeto) ? m : antes" "s#A.verbos.includes(objeto) ? m : antes#antes#"
sabota "AUTORIZACAO PREVIA condição emendada em outra vale" "'))[ .!]*\$');" "s#'))\[ .!\]\*\$');#'))[ .!]*');#"
sabota "AUTORIZACAO PREVIA outro PR vale" "porquePrevia = p.motivo || (outroPr !== undefined ?" "s#porquePrevia = p.motivo || (outroPr !== undefined ?#porquePrevia = p.motivo || (false ?#"
# Revisão 1 da Task 3 (20/12): forma fechada, negação, uso único, vencida, revogação, sem_acao, jeito, sem horário.
sabota "JUNTAR PRINCIPAL prévia fora da forma fechada vale" "  if (!m) return nega('forma'," "s#  if (!m) return nega('forma',#  if (!m \&\& !condicoes.size) return nega('forma',#;s#condicoes: new Set(\[m\[1\] !== undefined ? 'codex' : 'merge'\])#condicoes: m ? new Set([m[1] !== undefined ? 'codex' : 'merge']) : condicoes#"
sabota "JUNTAR PRINCIPAL prévia negação no leitor ignorada" "  if (neg) return nega('negacao'," "s#  if (neg) return nega('negacao',#  if (false) return nega('negacao',#"
sabota "JUNTAR PRINCIPAL prévia usada de novo vale" "      if (usada) return recusaS('autorizacao_previa_ja_usada" "s#      if (usada) return#      if (false) return#"
sabota "JUNTAR PRINCIPAL prévia sem número anterior à última juntada vale" "      if (vencida) return recusaS('autorizacao_previa_vencida" "s#      if (vencida) return#      if (false) return#"
sabota "JUNTAR PRINCIPAL prévia revogada vale" "      if (revoga) return recusaS('autorizacao_previa_revogada" "s#      if (revoga) return#      if (false) return#"
sabota "JUNTAR PRINCIPAL prévia revogada só por menção (retratação ignorada)" "  return NEGACAO_PREVIA.test(t) || " "s#  return NEGACAO_PREVIA.test(t) || #  return #"
sabota "JUNTAR PRINCIPAL prévia que só cita publicar cai em outro motivo" "if (!previa && p.codigo === 'sem_acao' && p.condicoes.size) return" "s#if (!previa \&\& p.codigo === 'sem_acao' \&\& p.condicoes.size) return#if (false) return#"
sabota "JUNTAR PRINCIPAL registro da prévia sem jeito previa" "    jeito: previa ? 'previa' : 'na_hora'," "s#jeito: previa ? 'previa' : 'na_hora',#jeito: 'na_hora',#"
sabota "JUNTAR PRINCIPAL prévia sem horário vale" "    const comHora = iguais.filter(h => Number.isFinite(h.ms));" "s#const comHora = iguais.filter(h => Number.isFinite(h.ms));#const comHora = iguais;#"
# 2ª revisão do uso-normal (3642956): "sem achados" do bot editado (updated_at ≠ created_at) não conta; o não editado conta.
sabota "JUNTAR PRINCIPAL codex editado conta como sem achados" "if (!editado) semAchados.push(c.created_at); }" "s#{ if (!editado) semAchados.push(c.created_at); }#{ semAchados.push(c.created_at); }#"
sabota "JUNTAR PRINCIPAL codex editado no mesmo dia conta" "const editado = c.updated_at !== undefined && c.updated_at !== c.created_at;" "s#c.updated_at !== undefined && c.updated_at !== c.created_at;#c.updated_at !== undefined \&\& String(c.updated_at).slice(0, 10) !== String(c.created_at).slice(0, 10);#"
sabota "JUNTAR PRINCIPAL codex editado: todo comentário com updated_at vira editado" "const editado = c.updated_at !== undefined && c.updated_at !== c.created_at;" "s#const editado = c.updated_at !== undefined && c.updated_at !== c.created_at;#const editado = c.updated_at !== undefined;#"
sabota_desp "JUNTAR PRINCIPAL despacho sem juntar_principal" "'mcp__balcao__juntar_principal', 'mcp__balcao__publicar']" "s#'mcp__balcao__juntar_principal', ##"
sabota_desp "PUBLICAR despacho sem publicar" "'mcp__balcao__juntar_principal', 'mcp__balcao__publicar']" "s#, 'mcp__balcao__publicar'##"
# PUBLICAR (Task 4, desenho 2026-12-20-publicar): a ferramenta publicar (deploy); uma sabotagem por regra.
# Mordida = balcao.test.js (provaPublicar) falha.
sabota "PUBLICAR ajudante ou sem despacho publica (não é só do principal)" "fn: publicar, principal: true, semLimpar: true }" "s#fn: publicar, principal: true, semLimpar: true }#fn: publicar, semLimpar: true }#"
sabota "PUBLICAR sem deploy configurado segue" "if (!Array.isArray(deploy) || !deploy.length) return recusaS('sem_deploy" "s#if (!Array.isArray(deploy) || !deploy.length) return recusaS('sem_deploy#if (false) return recusaS('sem_deploy#"
sabota "PUBLICAR fora do alvo publica" "if (!alvo || ramo !== alvo) return recusaS('fora_do_alvo" "s#if (!alvo || ramo !== alvo) return recusaS('fora_do_alvo#if (false) return recusaS('fora_do_alvo#"
sabota "PUBLICAR com mudança pendente publica" "if (pendente) return recusaS('mudanca_pendente" "s#if (pendente) return recusaS('mudanca_pendente#if (false) return recusaS('mudanca_pendente#"
sabota "PUBLICAR busca falhando segue" "if (busca.error || busca.status !== 0) return recusaS('busca_falhou" "s#if (busca.error || busca.status !== 0) return recusaS('busca_falhou#if (false) return recusaS('busca_falhou#"
sabota "PUBLICAR HEAD diferente do origin publica" "if (O !== H) return recusaS('head_diferente" "s#if (O !== H) return recusaS('head_diferente#if (false) return recusaS('head_diferente#"
sabota "PUBLICAR autorização ausente segue" "o Ewerton digitou autorizando publicar o '" "/autorizando publicar o '/s#if (!aut) return#if (false) return#"
sabota "PUBLICAR autorização não encontrada (não humana) segue" "pergunte a ele se pode publicar o ' + alvo + ' e copie o texto dele, igual.');" "/se pode publicar o ' + alvo + ' e copie/s#if (!iguais.length) return#if (false) return#"
sabota "PUBLICAR prévia sem merge registrado do HEAD publica" "if (!porqueP && !mergeH) return recusaS('condicao_nao_cumprida" "s#if (!porqueP \&\& !mergeH) return#if (false) return#"
sabota "PUBLICAR merge registrado de outro sha vale" "filter(x => x && x.merge === H && Number.isFinite" "s#filter(x => x \&\& x.merge === H \&\& Number.isFinite#filter(x => x \&\& x.merge \&\& Number.isFinite#"
sabota "PUBLICAR na hora anterior ao merge do HEAD vale" "const desdeMs = mergeH ? Date.parse(mergeH.data) : " "s#const desdeMs = mergeH ? Date.parse(mergeH.data) : #const desdeMs = #"
sabota "PUBLICAR resposta sem pergunta vale" "if (!p.endsWith('?')) return nao;" "s#if (!p.endsWith('?')) return nao;#if (false) return nao;#"
sabota "PUBLICAR resposta a pergunta sobre juntar vale" "if (!ACOES_AUTORIZACAO.publicar.verbos.some(w => palavraEm(ultima, w))) return nao;" "s#if (!ACOES_AUTORIZACAO.publicar.verbos.some(w => palavraEm(ultima, w))) return nao;#if (false) return nao;#"
sabota "PUBLICAR resposta a pergunta com alternativa (ou) vale" " || palavraEm(ultima, 'ou')) return nao;" "s# || palavraEm(ultima, 'ou')) return nao;#) return nao;#"
sabota "PUBLICAR resposta que é pergunta vale" "if (bruto.includes('?')) return 'é uma pergunta, não uma autorização.';" "s#if (bruto.includes('?')) return 'é uma pergunta#if (false) return 'é uma pergunta#"
sabota "PUBLICAR na hora por extenso fora da forma vale" "formaSemCondicao(A).test(resto) ?" "s#formaSemCondicao(A).test(resto) ?#true ?#"
sabota "PUBLICAR na hora por extenso na forma recusada" "'(?: (?:o |no )?(?:principal|main))?(?: agora)?[ .!]*\$'" "s#'(?: (?:o |no )?(?:principal|main))?(?: agora)?#'(?: agora)?#"
sabota "PUBLICAR prévia que só cita juntar autoriza publicar" "const p = lerAutorizacaoPrevia(aut, 'publicar');" "s#const p = lerAutorizacaoPrevia(aut, 'publicar');#const p = lerAutorizacaoPrevia(aut, 'juntar');#"
sabota "PUBLICAR prévia de outro PR vale" "if (outroPr !== undefined) porqueP =" "s#if (outroPr !== undefined) porqueP =#if (false) porqueP =#"
sabota "PUBLICAR prévia sem horário vale" "if (!porqueP && !comHora.length) porqueP =" "s#if (!porqueP \&\& !comHora.length) porqueP =#if (false) porqueP =#"
sabota "PUBLICAR prévia usada de novo vale" "') já rodou o deploy do ' + usada.sha + ' em '" "/já rodou o deploy do ' + usada.sha/s#if (usada) return#if (false) return#"
sabota "PUBLICAR deploy que falhou não gasta a autorização" "filter(x => x && Number.isInteger(x.codigo));" "s#filter(x => x \&\& Number.isInteger(x.codigo));#filter(x => x \&\& x.codigo === 0);#"
sabota "PUBLICAR pergunta na hora sem citar o alvo vale" "if (!nomes.some(n => " "s#if (!nomes.some(n => #if (false \&\& !nomes.some(n => #"
sabota "PUBLICAR autorização na hora usada de novo vale" "let quem = validas.filter(h => !usadaPor(h)).pop() || null" "s#let quem = validas.filter(h => !usadaPor(h)).pop() || null#let quem = validas.pop() || null#"
sabota "PUBLICAR prévia anterior à última publicação vale" "é anterior à última publicação desta sessão" "/anterior à última publicação desta sessão/s#if (!p.prs.length#if (false \&\& !p.prs.length#"
sabota "PUBLICAR prévia revogada vale" "(negação, espera ou menção a publicar/deploy)" "/menção a publicar.deploy/s#if (revoga) return#if (false) return#"
sabota "PUBLICAR segredo sai sem máscara" ".filter(v => v.length >= 6).sort(" "s#.filter(v => v.length >= 6).sort(#.filter(v => false).sort(#"
sabota "PUBLICAR segredo curto mascara a saída" ".filter(v => v.length >= 6).sort(" "s#.filter(v => v.length >= 6).sort(#.filter(v => v.length >= 1).sort(#"
sabota "PUBLICAR segredo com acesso de outros aceito" "(st.mode & 0o077) !== 0) return { erro: 'segredo_inseguro" "s#(st.mode \& 0o077) !== 0#(st.mode \& 0o000) !== 0#"
sabota "PUBLICAR segredo de outro dono aceito" "if (!st.isFile() || st.uid !== 0 || (st.mode & 0o077) !== 0) return { erro: 'segredo_inseguro" "s#if (!st.isFile() || st.uid !== 0 || (st.mode \& 0o077) !== 0) return { erro#if (!st.isFile() || false || (st.mode \& 0o077) !== 0) return { erro#"
sabota "PUBLICAR segredo por link aceito" "fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK" "s#fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK#fs.constants.O_RDONLY | fs.constants.O_NONBLOCK#"
sabota "PUBLICAR segredo com linha ruim ignorada" "if (!m) return { erro: 'segredo_invalido" "s#if (!m) return { erro: 'segredo_invalido#if (!m) continue; if (false) return { erro: 'segredo_invalido#"
sabota "PUBLICAR segredo fora do env do deploy" "Object.assign(env, seg.vars);" "s#Object.assign(env, seg.vars);#Object.assign(env, {});#"
sabota "PUBLICAR env do balcão vaza ao deploy" "const env = { PATH: PATH_LIMPO, LANG: 'C.UTF-8', HOME: homeDeploy," "s#const env = { PATH: PATH_LIMPO, LANG: 'C.UTF-8', HOME: homeDeploy,#const env = { ...process.env, PATH: PATH_LIMPO, LANG: 'C.UTF-8', HOME: homeDeploy,#"
sabota "PUBLICAR deploy roda como balcao (mesmo uid do agente)" "'-u', USUARIO_DEPLOY, '--', ...deploy]" "s#'-u', USUARIO_DEPLOY, '--', ...deploy]#'-u', USUARIO, '--', ...deploy]#"
sabota "PUBLICAR runuser troca o env limpo pelo do passwd" "BIN.runuser, '-m', '-u', USUARIO_DEPLOY" "s#BIN.runuser, '-m', '-u', USUARIO_DEPLOY#BIN.runuser, '-u', USUARIO_DEPLOY#"
sabota "PUBLICAR deploy com HOME /tmp compartilhado" "LANG: 'C.UTF-8', HOME: homeDeploy, TMPDIR: copia.tmp," "s#LANG: 'C.UTF-8', HOME: homeDeploy, TMPDIR: copia.tmp,#LANG: 'C.UTF-8', HOME: '/tmp', TMPDIR: copia.tmp,#"
sabota "PUBLICAR deploy lê o .npmrc do usuário" "TMPDIR: copia.tmp, NPM_CONFIG_USERCONFIG: '/dev/null'," "s#TMPDIR: copia.tmp, NPM_CONFIG_USERCONFIG: '/dev/null',#TMPDIR: copia.tmp,#"
sabota "PUBLICAR HOME do deploy não é apagado" "try { fs.rmSync(homeDeploy, { recursive: true, force: true }); }" "s#try { fs.rmSync(homeDeploy, { recursive: true, force: true }); }#try { }#"
sabota "PUBLICAR na hora ignora revogação" "const revoga = humanas.slice(humanas.indexOf(quem) + 1).find(" "s#const revoga = humanas.slice(humanas.indexOf(quem) + 1).find(#const revoga = [].find(#"
sabota "PUBLICAR deploy roda como root" "BIN.runuser, '-m', '-u', USUARIO_DEPLOY, '--', ...deploy]" "s#BIN.runuser, '-m', '-u', USUARIO_DEPLOY, '--', ...deploy\]#BIN.runuser, '-m', '-u', 'root', '--', ...deploy]#"
sabota "PUBLICAR deploy fora da raiz" "{ cwd: copia.obra, env, timeout: TEMPO_DEPLOY_MS," "s#{ cwd: copia.obra, env, timeout: TEMPO_DEPLOY_MS,#{ cwd: '/', env, timeout: TEMPO_DEPLOY_MS,#"
sabota "PUBLICAR deploy sem tempo-limite" "{ cwd: copia.obra, env, timeout: TEMPO_DEPLOY_MS," "s#{ cwd: copia.obra, env, timeout: TEMPO_DEPLOY_MS,#{ cwd: copia.obra, env, timeout: 0,#"
sabota "PUBLICAR tempo-limite não mata a árvore do deploy" "BIN.unshare, '--pid', '--fork', '--kill-child', '--', BIN.runuser, '-m', '-u', USUARIO_DEPLOY, '--', ...deploy]" "s#BIN.unshare, '--pid', '--fork', '--kill-child', '--', BIN.runuser, '-m', '-u', USUARIO_DEPLOY, '--', ...deploy\]#BIN.runuser, '-m', '-u', USUARIO_DEPLOY, '--', ...deploy]#"
sabota "PUBLICAR tempo-limite vira código 0" "const codigo = r.status === null ? 124 : r.status;" "s#const codigo = r.status === null ? 124 : r.status;#const codigo = r.status === null ? 0 : r.status;#"
sabota "PUBLICAR deploy que falha vira PUBLICADO" "if (codigo !== 0) return recusaS('deploy_falhou" "s#if (codigo !== 0) return recusaS('deploy_falhou#if (false) return recusaS('deploy_falhou#"
sabota "PUBLICAR sem registro em publicar.jsonl" "try { anotarPareceres('publicar.jsonl', reg); }" "s#try { anotarPareceres('publicar.jsonl', reg); }#try { }#"
sabota "PUBLICAR registro com jeito fixo" "codigo, jeito, autorizacao: aut," "s#codigo, jeito, autorizacao: aut,#codigo, jeito: 'na_hora', autorizacao: aut,#"
sabota "PUBLICAR deploy roda na raiz em vez da cópia limpa" "{ cwd: copia.obra, env, timeout: TEMPO_DEPLOY_MS" "s#{ cwd: copia.obra, env, timeout: TEMPO_DEPLOY_MS#{ cwd: raiz(), env, timeout: TEMPO_DEPLOY_MS#"
sabota "PUBLICAR TMPDIR fora do HOME privado" "HOME: homeDeploy, TMPDIR: copia.tmp," "s#HOME: homeDeploy, TMPDIR: copia.tmp,#HOME: homeDeploy, TMPDIR: '/tmp',#"
sabota "PUBLICAR na hora aceita o alvo como pedaço de outro nome" "0-9._/-])').test(ultima)" "s#0-9._/-])').test(ultima)#0-9])').test(ultima)#"
sabota "PUBLICAR na hora só revoga por palavras" "find(h => h.texto !== aut);" "s#find(h => h.texto !== aut);#find(h => h.texto !== aut \\&\\& revogaPreviaPublicar(h.texto));#"
sabota "PUBLICAR início sem fim não gasta a autorização" "inicios.find(x => x.autorizacao === aut" "s#inicios.find(x => x.autorizacao === aut#inicios.find(x => false \\&\\& x.autorizacao === aut#"
sabota "PUBLICAR roda sem registrar o início" "    return recusaS('registro_falhou" "s#    return recusaS('registro_falhou#    if (false) return recusaS('registro_falhou#"
sabota "PUBLICAR cópia não confere o hash dos objetos" "    if (h !== sha) throw new Error('hash não confere" "s#    if (h !== sha) throw new Error('hash não confere#    if (false) throw new Error('hash não confere#"
sabota "PUBLICAR cópia lê o .git da raiz com replace" "GIT_DIR: vazio, GIT_OBJECT_DIRECTORY" "s#GIT_DIR: vazio, GIT_OBJECT_DIRECTORY#GIT_DIR: comum, GIT_OBJECT_DIRECTORY#;s#, GIT_NO_REPLACE_OBJECTS: '1' };# };#"
sabota "PUBLICAR não instala as dependências travadas" "const temLock = fs.existsSync(path.join(copia.obra, 'package-lock.json'));" "s#const temLock = fs.existsSync(path.join(copia.obra, 'package-lock.json'));#const temLock = false;#"
sabota "PUBLICAR cópia lê o .git como root" "  const r = spawnSync(BIN.runuser, ['-m', '-u', USUARIO, '--', BIN.git, ...args]," "s#  const r = spawnSync(BIN.runuser, \\['-m', '-u', USUARIO, '--', BIN.git, ...args\\],#  const r = spawnSync(BIN.git, [...args],#"
sabota "PUBLICAR cópia não conta entradas" "        entradas += es.length * mult;" "s#        entradas += es.length \\* mult;#        entradas += 0;#"
sabota "PUBLICAR cópia sem teto de bytes" "    if (total > LIMITE_COPIA.bytes)" "s#    if (total > LIMITE_COPIA.bytes)#    if (false)#"
sabota "PUBLICAR aceita lockfile inseguro" "    if (ml) {" "s#    if (ml) {#    if (false) {#"
sabota "PUBLICAR npm ci lê o .npmrc do projeto" "let tem = false; try { fs.lstatSync(npmrc); tem = true; }" "s#let tem = false; try { fs.lstatSync(npmrc); tem = true; }#let tem = false; try { fs.lstatSync(npmrc); } catch (e) {}; try { throw 0; }#"
sabota "PUBLICAR npx pode instalar pacote" "    NPM_CONFIG_CACHE: homeDeploy + '/.npm', NPM_CONFIG_YES: 'false' };" "s#NPM_CONFIG_YES: 'false' };#NPM_CONFIG_YES_X: 'false' };#"
sabota "PUBLICAR aceita inBundle no nível do projeto" "|| []).length < 2 || e.resolved !== undefined) return k" "s#|| \[\]).length < 2 || e.resolved !== undefined) return k#|| []).length < 0 \&\& e.resolved !== undefined) return k#"
sabota "PUBLICAR ignora o npm-shrinkwrap.json" "  if (opcoes && opcoes.shrinkwrap) return" "s#  if (opcoes \\&\\& opcoes.shrinkwrap) return#  if (false) return#"
sabota "PUBLICAR npx aceita pacote que começa com -" "!/^(@[a-z0-9][a-z0-9._-]*\\/)?[a-z0-9][a-z0-9._-]*\$/i.test(pac)" "s#!/^(@\\[a-z0-9\\]\\[a-z0-9._-\\]\\*\\\\/)?\\[a-z0-9\\]\\[a-z0-9._-\\]\\*\\\$/i.test(pac)#!/^-?[a-z0-9-]+\$/i.test(pac)#"
sabota "PUBLICAR root devolve o .npmrc pela cópia trocada" "    if (!inst.error && !(depois && depois.isDirectory()" "s#    if (!inst.error \\&\\& !(depois#    if (false \\&\\& !(depois#;s#const dv = spawnSync(BIN.runuser, \\['-u', USUARIO_DEPLOY, '--', '/bin/cp', '-P',#const dv = spawnSync('/bin/cp', ['-P',#"
sabota "PUBLICAR npm sem package.json na cópia sobe até /tmp" "  if (opcoes && opcoes.semPackageJson && (usaNpm" "s#  if (opcoes \\&\\& opcoes.semPackageJson \\&\\& (usaNpm#  if (false \\&\\& (usaNpm#"
sabota "PUBLICAR não confere as pastas acima da cópia" "throw new Error('pasta acima da cópia gravável" "s#throw new Error('pasta acima da cópia gravável#void ('pasta acima da cópia gravável#"
sabota "PUBLICAR cópia de volta em /tmp" "  const h = fs.mkdtempSync(path.join(base, 'home-'));" "s#  const h = fs.mkdtempSync(path.join(base, 'home-'));#  const h = fs.mkdtempSync('/tmp/balcao-deploy-home-');#"
# EXDEV 2: o .npmrc sai da cópia sem rename (o rename entre pastas depende de como a máquina monta /tmp e /var/lib).
sabota "PUBLICAR guarda do .npmrc volta ao rename" "guardarNpmrc(npmrc, path.join(guarda, 'npmrc'));" "s#guardarNpmrc(npmrc, path.join(guarda, 'npmrc'));#fs.renameSync(npmrc, path.join(guarda, 'npmrc'));#"
# Cada proteção de guardarNpmrc sozinha (provaGuardarNpmrc): a cópia roda como root e a guarda é legível por outros.
sabota "PUBLICAR guarda do .npmrc segue o link" "  const st = fs.lstatSync(origem);" "s#^  const st = fs.lstatSync(origem);#  const st = fs.statSync(origem);#;s#fs.openSync(origem, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | #fs.openSync(origem, fs.constants.O_RDONLY | #"
sabota "PUBLICAR guarda do .npmrc descarta o link" "fs.symlinkSync(fs.readlinkSync(origem), destino);" "s#fs.symlinkSync(fs.readlinkSync(origem), destino);#;#"
sabota "PUBLICAR guarda do .npmrc aceita fifo" "  } else if (st.isFile()) {" "s#^  } else if (st.isFile()) {#  } else if (st.isFile() || st.isFIFO()) {#;s#if (!f.isFile() || f.ino !== st.ino#if (!(f.isFile() || f.isFIFO()) || f.ino !== st.ino#"
sabota "PUBLICAR guarda do .npmrc sem conferir o fstat" "if (!f.isFile() || f.ino !== st.ino || f.dev !== st.dev) throw" "s#if (!f.isFile() || f.ino !== st.ino || f.dev !== st.dev) throw#if (false) throw#"
sabota "PUBLICAR guarda do .npmrc abre link trocado" "fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK" "s#fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK#fs.constants.O_NONBLOCK#"
sabota "PUBLICAR guarda do .npmrc trava em fifo trocada" "fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK" "s#fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK#fs.constants.O_NOFOLLOW#"

# COBERTURA (19/12, achado em trabalho real): teste de cobertura para comportamento que JÁ existe (registrar_cobertura).
# Só o teste declarado ("cobertura:") no passo do plano aprovado, só acréscimo, sem produção, só se passar no HEAD; vira
# commit COBERTURA com Passo, que a condição 7 do entregar aceita só na forma do balcão. Uma sabotagem por regra.
sabota "COBERTURA plano não guarda as coberturas" "    ...(Object.keys(coberturasDoPlano(conteudo)).length ? { coberturas: coberturasDoPlano(conteudo) } : {})," "s#    ...(Object.keys(coberturasDoPlano(conteudo)).length ? { coberturas: coberturasDoPlano(conteudo) } : {}),##"
sabota "COBERTURA plano aceita cobertura fora da pasta de testes" "if (testeSeguro(d) !== d) faltas.push('passo ' + num + ': \"cobertura: '" "s#if (testeSeguro(d) !== d) faltas.push('passo ' + num + ': \"cobertura: #if (false) faltas.push('passo ' + num + ': \"cobertura: #"
sabota "COBERTURA sem plano aprovado aceita" "  if (!plano || plano.veredito !== 'aprova') return recusa('sem_plano_aprovado — esta sessão não tem plano aprovado pelo revisor; registre o plano (registrar_plano) com o passo" "s#  if (!plano || plano.veredito !== 'aprova') return recusa('sem_plano_aprovado — esta sessão não tem plano aprovado pelo revisor; registre o plano (registrar_plano) com o passo#  if (false) return recusa('sem_plano_aprovado — esta sessão não tem plano aprovado pelo revisor; registre o plano (registrar_plano) com o passo#"
sabota "COBERTURA passo sem cobertura: aceito" "  if (!declCob.length) return recusa('cobertura_nao_declarada" "s#  if (!declCob.length) return#  if (false) return#"
sabota "COBERTURA arquivo diferente do declarado aceito" "  if (!declCob.includes(alvo)) return recusa(" "s#  if (!declCob.includes(alvo)) return#  if (false) return#"
sabota "COBERTURA remoção ou alteração de linha aceita" "    if (!soAcrescenta(velho, conteudo)) return recusa(" "s#    if (!soAcrescenta(velho, conteudo)) return#    if (false) return#"
sabota "COBERTURA conteúdo igual ao HEAD aceito" "    if (conteudo === velho) return recusa('sem_acrescimo" "s#    if (conteudo === velho) return#    if (false) return#"
sabota "COBERTURA argumento a mais (produção junto) aceito" "  if (sobra.length) return recusa('so_teste" "s#  if (sobra.length) return#  if (false) return#"
sabota "COBERTURA arquivo de produção no lugar do teste" "  const alvo = testeSeguro(a.arquivo);" "s#  const alvo = testeSeguro(a.arquivo);#  const alvo = testeSeguro(a.arquivo) || codigoSeguro(a.arquivo);#"
sabota "COBERTURA teste que falha aceito" "  if (rodada.codigo !== 0) {" "s#  if (rodada.codigo !== 0) {#  if (false) {#"
sabota "COBERTURA recusa não restaura o teste" "  const restaurar = () => { if (existia) git('checkout', '-q', 'HEAD', '--', alvo); else fs.rmSync(abs, { force: true }); };" "s#  const restaurar = () => { if (existia) git('checkout', '-q', 'HEAD', '--', alvo); else fs.rmSync(abs, { force: true }); };#  const restaurar = () => {};#"
sabota "COBERTURA com RED pendente aceita" "'); faça o GREEN dele antes da cobertura" "s#  if (pend) return recusa('red_pendente — há RED pendente (' + pend.teste + '); faça o GREEN dele antes da cobertura#  if (false) return recusa('red_pendente — há RED pendente (' + pend.teste + '); faça o GREEN dele antes da cobertura#"
sabota "COBERTURA commit sem Passo" "Passo: ' + a.passo" "s#Passo: ' + a.passo#Fase: ' + a.passo#"
sabota_desp "COBERTURA despacho sem registrar_cobertura" "'mcp__balcao__registrar_green', 'mcp__balcao__registrar_cobertura', " "s#'mcp__balcao__registrar_cobertura', ##"
sabota_entr "COBERTURA entregar não reconhece o commit (sem conferir despacho)" "  if (!tipo && RE_COBERTURA.test(linhas[0])) tipo = 'COBERTURA';" "s#  if (!tipo \&\& RE_COBERTURA.test(linhas\[0\])) tipo = 'COBERTURA';##"
sabota_entr "COBERTURA entregar aceita despacho de outra ferramenta" "FERRAMENTA_DO_TIPO.COBERTURA = 'mcp__balcao__registrar_cobertura';" "s#FERRAMENTA_DO_TIPO.COBERTURA = 'mcp__balcao__registrar_cobertura';#FERRAMENTA_DO_TIPO.COBERTURA = 'mcp__balcao__registrar_red';#"
sabota_entr "COBERTURA entregar aceita sem Passo" "&& n === 5 && linhas[1] === '' && RE_PASSO.test(linhas[2])) {" "s#\&\& n === 5 \&\& linhas\[1\] === '' \&\& RE_PASSO.test(linhas\[2\])) {#\&\& linhas[1] === '') {#"
sabota_entr "COBERTURA entregar aceita sobre RED pendente" "    if (st.pend) estranho('COBERTURA sobre RED pendente');" "s#    if (st.pend) estranho('COBERTURA sobre RED pendente');##"
sabota_entr "COBERTURA entregar aceita fora de testes.pasta" "    if (deps.testeSeguro(teste) !== teste) estranho('COBERTURA fora de testes.pasta');" "s#    if (deps.testeSeguro(teste) !== teste) estranho('COBERTURA fora de testes.pasta');##"
sabota_entr "COBERTURA entregar aceita código junto" "    if (mudou.length !== 1 || mudou[0].caminho !== teste || (mudou[0].status !== 'A' && mudou[0].status !== 'M')) estranho(" "s#    if (mudou.length !== 1 || mudou\[0\].caminho !== teste || (mudou\[0\].status !== 'A' \&\& mudou\[0\].status !== 'M')) estranho(#    if (false) estranho(#"
sabota_entr "COBERTURA entregar aceita sha256 errado" "!== m[2]) estranho('sha256 da COBERTURA não bate com o assunto');" "s#!== m\[2\]) estranho('sha256 da COBERTURA#\&\& false) estranho('sha256 da COBERTURA#"
sabota_entr "COBERTURA entregar aceita remover ou alterar linha" "    if (mudou[0].status === 'M' && !soAcrescenta(" "s#    if (mudou\[0\].status === 'M' \&\& !soAcrescenta(#    if (false \&\& !soAcrescenta(#"
sabota_entr "COBERTURA soAcrescenta aceita qualquer conteúdo" "  return i === vs.length;" "s#  return i === vs.length;#  return true;#"

# PORTA COBERTURA (19/12): registrar_cobertura passa pela porta do balcão (Skill TDD antes, como o RED) e conta
# como trabalho no Stop (verification-before-completion depois). Uma sabotagem por regra.
sabota_porta "PORTA COBERTURA porta não exige Skill TDD na cobertura" "const PORTAS = new Set(['mcp__balcao__registrar_red', 'mcp__balcao__registrar_green', 'mcp__balcao__registrar_cobertura'])" "s#, 'mcp__balcao__registrar_cobertura'\])#])#"
sabota_portastop "PORTA COBERTURA Stop não conta cobertura como trabalho" "const TRABALHO = new Set(['mcp__balcao__registrar_green', 'mcp__balcao__registrar_cobertura', 'mcp__balcao__juntar'])" "s#'mcp__balcao__registrar_cobertura', 'mcp__balcao__juntar'#'mcp__balcao__juntar'#"

# SKILL AJUDANTE (19/12): as checagens de Skill do balcão (e o marco da recusa) leem o arquivo de QUEM CHAMA (o do
# ajudante em <sessão>/subagents/[workflows/<wf>/]agent-<id>.jsonl); cuidados da coordenadora (1)–(3) e itens (a)–(f)
# da auditoria. Uma sabotagem por regra.
sabota "SKILL AJUDANTE ajudante lido no transcript do principal" "return { arquivo: achados[0] || path.join(sub, nome), quem };" "s#return { arquivo: achados\[0\] || path.join(sub, nome), quem };#return { arquivo: tp, quem };#"
sabota "SKILL AJUDANTE agent_id fora do formato aceito" "if (typeof ctx.agente !== 'string' || !RE_AGENTE.test(ctx.agente)) return { erro:" "s#typeof ctx.agente !== 'string' || !RE_AGENTE.test(ctx.agente)#typeof ctx.agente !== 'string'#"
sabota "SKILL AJUDANTE cuidado 1: sem releitura do arquivo do ajudante" "const LEITURAS_SKILL = 3," "s#const LEITURAS_SKILL = 3,#const LEITURAS_SKILL = 1,#"
sabota "SKILL AJUDANTE cuidado 2: recusa sem o arquivo lido" "onde = 'lido ' + q.arquivo + ' (' + q.quem + ')';" "s#onde = 'lido ' + q.arquivo + #onde = 'lido ' + #"
sabota "SKILL AJUDANTE cuidado 2: recusa sem o agent_id" "const quem = 'ajudante agent_id ' + ctx.agente;" "s#const quem = 'ajudante agent_id ' + ctx.agente;#const quem = 'ajudante';#"
sabota "SKILL AJUDANTE cuidado 3: linhas reais do ajudante (isSidechain) ignoradas" "if (!o || typeof o !== 'object') continue;" "s#if (!o || typeof o !== 'object') continue;#if (!o || typeof o !== 'object' || o.isSidechain) continue;#"
sabota "SKILL AJUDANTE (a): pedir_decisao de ajudante guarda o arquivo do ajudante" "const transcript = typeof ctx.transcript === 'string' ? ctx.transcript : null;" "s#? ctx.transcript : null;#? (transcriptDeQuemChama(ctx).arquivo || null) : null;#"
sabota "SKILL AJUDANTE (b): marco da recusa do ajudante vem do transcript do principal" "try { return { arquivo: q.arquivo, bytes: fs.statSync(q.arquivo).size }; }" "s#return { arquivo: q.arquivo, bytes: fs.statSync(q.arquivo).size };#return { arquivo: ctx.transcript, bytes: fs.statSync(ctx.transcript).size };#"
sabota_desp "SKILL AJUDANTE (c): despacho aceita transcript_path relativo" "!path.isAbsolute(transcript) ||" "s#!path.isAbsolute(transcript) ||##"
sabota_desp "SKILL AJUDANTE (c): despacho aceita transcript_path não normalizado" "path.normalize(transcript) !== transcript ||" "s#path.normalize(transcript) !== transcript ||##"
sabota_desp "SKILL AJUDANTE (c): despacho aceita transcript de outro nome" "path.basename(transcript) !== sessao + '.jsonl')" "s#path.basename(transcript) !== sessao + '.jsonl')#false)#"
sabota "SKILL AJUDANTE (d): balcão ignora ajudante de workflow" "if (fs.existsSync(f)) achados.push(f); }" "s#if (fs.existsSync(f)) achados.push(f); }#}#"
sabota "SKILL AJUDANTE (d): balcão aceita dois arquivos do mesmo ajudante" "if (achados.length > 1) return" "s#if (achados.length > 1) return#if (achados.length > 9) return#"
sabota_porta "SKILL AJUDANTE (d): porta ignora ajudante de workflow" "if (fs.existsSync(f)) achados.push(f) }" "s#if (fs.existsSync(f)) achados.push(f) }#}#"
sabota_porta "SKILL AJUDANTE (d): porta aceita dois arquivos do mesmo ajudante" "if (achados.length > 1) nega(" "s#if (achados.length > 1) nega(#if (achados.length > 9) nega(#"
sabota_portaagent "SKILL AJUDANTE (d): porta do Agent ignora ajudante de workflow" "if (fs.existsSync(f)) achados.push(f) }" "s#if (fs.existsSync(f)) achados.push(f) }#}#"
sabota_portaagent "SKILL AJUDANTE (d): porta do Agent aceita dois arquivos do mesmo ajudante" "if (achados.length > 1) nega(" "s#if (achados.length > 1) nega(#if (achados.length > 9) nega(#"
sabota_portastop "SKILL AJUDANTE (d): Stop ignora o trabalho de ajudante de workflow" "trabalho.push(...resultados(lerLinhas(path.join(sub, 'workflows', w, n)), daSessao, b => TRABALHO.has(b.name)))" "s#trabalho.push(...resultados(lerLinhas(path.join(sub, 'workflows', w, n)), daSessao, b => TRABALHO.has(b.name)))#void 0#"
sabota "SKILL AJUDANTE (e): balcão recusa o nome curto da Skill gerenciada" "(b.input.skill === skill || (curto && b.input.skill === curto))" "s#(b.input.skill === skill || (curto && b.input.skill === curto))#b.input.skill === skill#"
sabota "SKILL AJUDANTE (f): tool_result com <tool_use_error> conta" "!temErroNoTexto(b.content) && usos.has" "s#!temErroNoTexto(b.content) && usos.has#usos.has#"

# DESPACHO LEVE (19/12): o sha256 do binário do pino é lido em blocos (nunca inteiro), conferido em todo processo, e a
# porta --despacho valida a entrada ANTES de carregar o pino. Uma sabotagem por regra.
sabota_desp "DESPACHO LEVE pino volta a ler o binário inteiro (readFileSync)" "sha256Arquivo(o.exe) === o.sha256" "s#sha256Arquivo(o.exe) === o.sha256#sha256(fs.readFileSync(o.exe)) === o.sha256#"
sabota_desp "DESPACHO LEVE bloco do tamanho do arquivo (tudo na memória)" "const BLOCO_HASH = 1024 * 1024;" "s#const BLOCO_HASH = 1024 \* 1024;#const BLOCO_HASH = 64 * 1024 * 1024;#"
sabota_desp "DESPACHO LEVE hash ignora o último bloco (parcial)" "      if (n === 0) break;" "s#      if (n === 0) break;#      if (n < BLOCO_HASH) break;#"
sabota_desp "DESPACHO LEVE aceita hash diferente" "sha256Arquivo(o.exe) === o.sha256" "s#sha256Arquivo(o.exe) === o.sha256#sha256Arquivo(o.exe).length === 64#"
sabota_desp "DESPACHO LEVE leitura do binário que falha aceita o pino" "sha256Arquivo(o.exe) === o.sha256" "s#sha256Arquivo(o.exe) === o.sha256#(() => { try { return sha256Arquivo(o.exe) === o.sha256; } catch (e) { return true; } })()#"
sabota_desp "DESPACHO LEVE gravarDespacho deixa de validar a entrada" "    if (invalida) return invalida;" "s#    if (invalida) return invalida;#    void invalida;#"
sabota "DESPACHO LEVE porta carrega o pino antes de validar a entrada" "r = despacho.validarEntrada(entrada) || despacho.gravarDespacho(entrada, { dir: dirDespachos(), pino: pinoClaude() });" "s#r = despacho.validarEntrada(entrada) || despacho.gravarDespacho(entrada, { dir: dirDespachos(), pino: pinoClaude() });#const pv = pinoClaude(); r = despacho.validarEntrada(entrada) || despacho.gravarDespacho(entrada, { dir: dirDespachos(), pino: pv });#"

# TRANSCRIPT GRANDE (19/12): sessão de dias passa de 64 MB de conversa; as portas e o balcão leem o transcript em
# streaming, sem teto, e a recusa que a Skill não resolve não manda invocar a Skill. Uma sabotagem por regra.
sabota_pask "TRANSCRIPT GRANDE Stop volta o teto de 64 MB" "  const filtro = filtroDeLinhas(TRECHOS)" "s#  const filtro = filtroDeLinhas(TRECHOS)#  const filtro = filtroDeLinhas(TRECHOS); if (fs.statSync(arq).size > 64 * 1024 * 1024) throw Object.assign(new Error('transcript grande demais: ' + arq), { code: 'ENAOARQUIVO' })#"
sabota_portastop "TRANSCRIPT GRANDE Stop manda invocar a Skill em toda recusa" "(pedeSkill ? ' ' + INSTRUCAO : '')" "s#(pedeSkill ? ' ' + INSTRUCAO : '')#(' ' + INSTRUCAO)#"
sabota_pask "TRANSCRIPT GRANDE Stop esquece os resultados do trabalho (filtro sem anota)" "{ linhas.push(o); filtro.anota(o) }" "s#{ linhas.push(o); filtro.anota(o) }#{ linhas.push(o) }#"
sabota_pask "TRANSCRIPT GRANDE leitor decodifica o pedaço do bloco sozinho (caractere partido)" "if (ini < n) resto.push(Buffer.from(b.subarray(ini)))" "s#if (ini < n) resto.push(Buffer.from(b.subarray(ini)))#if (ini < n) resto.push(Buffer.from(b.subarray(ini).toString('utf8')))#"
sabota_pask "TRANSCRIPT GRANDE leitor: desde além do fim (encolheu) volta ao começo" "Math.min(op.desde, fim) : 0" "s#Math.min(op.desde, fim) : 0#(op.desde > fim ? 0 : op.desde) : 0#"
sabota_pask "TRANSCRIPT GRANDE leitor perde a última linha sem quebra" "if (!quer || quer(linha)) yield linha.toString('utf8') }" "s#if (!quer || quer(linha)) yield linha.toString('utf8') }#}#"
sabota_pask "TRANSCRIPT GRANDE filtro esquece o tool_use anotado (tool_result fica fora)" "ids.add(b.id)" "s#ids.add(b.id)#void b#"
sabota_porta "TRANSCRIPT GRANDE porta filtra sem o tool_use_id do próprio registro" "filtroDeLinhas(['\"Skill\"', JSON.stringify(ent.tool_use_id)])" "s#, JSON.stringify(ent.tool_use_id)\])#])#"
sabota "TRANSCRIPT GRANDE balcão volta o teto de 64 MB na conversa" "  const linhas = linhasDoArquivo(transcript, { flags: fs.constants.O_NOFOLLOW, exigeArquivo: true });" "s#  const linhas = linhasDoArquivo(transcript, { flags: fs.constants.O_NOFOLLOW, exigeArquivo: true });#  if (fs.statSync(transcript).size > 64 * 1024 * 1024) throw new Error('transcript grande demais');\n&#"
sabota "TRANSCRIPT GRANDE pedido de decisão de conversa grande vira órfão" "  if (!st.isFile()) return 'transcript não é arquivo comum';" "s#  if (!st.isFile()) return 'transcript não é arquivo comum';#&\n  if (st.size > 64 * 1024 * 1024) return 'transcript grande demais';#"
sabota "TRANSCRIPT GRANDE transcript que encolheu aceito (Skill lida desde o começo)" "Math.min(op.desde, fim) : 0;" "s#Math.min(op.desde, fim) : 0;#(op.desde > fim ? 0 : op.desde) : 0;#"
# v10 B: stopLimpo (Stop por sessão) e os leitores que saíram do porta_stop.mjs para o porta_skill_aceita.mjs. Uma por regra.
sabota_pask "v10 B stopLimpo aceita verificação anterior ao último trabalho" "  return em > aposMs ? {" "s#  return em > aposMs ? {#  return em > 0 ? {#"
sabota_pask "v10 B stopLimpo aceita verificação no mesmo instante do trabalho" "  return em > aposMs ? {" "s#  return em > aposMs ? {#  return em >= aposMs ? {#"
sabota_pask "v10 B stopLimpo aceita horário do trabalho ausente" "  if (!Number.isFinite(aposMs)) return { ok: false, motivo: 'ambiguo' }" "s#  if (!Number.isFinite(aposMs)) return { ok: false, motivo: 'ambiguo' }#  aposMs = Number(aposMs) || 0#"
sabota_pask "v10 B stopLimpo aceita transcript relativo" "if (typeof transcript !== 'string' || !path.isAbsolute(transcript))" "s#if (typeof transcript !== 'string' || !path.isAbsolute(transcript))#if (typeof transcript !== 'string')#"
sabota_pask "v10 B stopLimpo ignora as bases injetadas" "  const daSkill = bases || basesDeSkill(" "s#  const daSkill = bases || basesDeSkill(#  const daSkill = basesDeSkill(#"
sabota_pask "v10 B leitor aceita verificação que falhou" "const semErro = b => b.is_error !== true &&" "s#const semErro = b => b.is_error !== true \&\&#const semErro = b => true || #"
sabota_pask "v10 B leitor aceita linha sem horário" "  if (!Number.isFinite(t)) throw Object.assign(" "s#  if (!Number.isFinite(t)) throw .*#  if (!Number.isFinite(t)) return Infinity#"
sabota_pask "v10 B leitor conta a verificação do ajudante como do principal" "export const doPrincipal = o => o.isSidechain === false" "s#export const doPrincipal = o => .*#export const doPrincipal = () => true#"

# PLANO POR SESSAO (19/12): a marca do plano escalado (plano-<sessao>.json) e a da escalada da revisão (escalada-*.json)
# barram só a entrega da sessão dona, sempre: nunca viram órfãs (transcript morto/link/grande continua barrando). Uma
# por regra: as do resolverDecisoes são julgadas pelo entregar.test.js (casos 6a-6e); as da gravação, pelo balcao.test.js.
sabota_entrb "PLANO POR SESSAO marca com dona volta a barrar todos" "vivas.push({ nome, sessao: donaDaMarca, global: false," "s#vivas.push({ nome, sessao: donaDaMarca, global: false,#vivas.push({ nome, sessao: donaDaMarca, global: true,#"
sabota_entrb "PLANO POR SESSAO marca perde a sessão dona" "vivas.push({ nome, sessao: donaDaMarca, global: false," "s#vivas.push({ nome, sessao: donaDaMarca, global: false,#vivas.push({ nome, sessao: null, global: false,#"
sabota_entrb "PLANO POR SESSAO mensagem do humano resolve a marca" "        vivas.push({ nome, sessao: donaDaMarca, global: false, motivo: rec.motivo, data: rec.data });" "s#^        vivas.push({ nome, sessao: donaDaMarca, global: false, motivo: rec.motivo, data: rec.data });#        vivas.push(resolverDecisao(nome, texto, ctx, entrega));#"
sabota_entrb "PLANO POR SESSAO marca vira órfã com transcript morto" "        vivas.push({ nome, sessao: donaDaMarca, global: false, motivo: rec.motivo, data: rec.data });" "s#^        vivas.push({ nome, sessao: donaDaMarca, global: false, motivo: rec.motivo, data: rec.data });#        if ([null, 'sem transcript'].indexOf(transcriptMorto(rec.transcript)) < 0) continue; vivas.push({ nome, sessao: donaDaMarca, global: false, motivo: rec.motivo, data: rec.data });#"
sabota_entrb "PLANO POR SESSAO marca sem transcript deixa de barrar a dona" "        vivas.push({ nome, sessao: donaDaMarca, global: false, motivo: rec.motivo, data: rec.data });" "s#^        vivas.push({ nome, sessao: donaDaMarca, global: false, motivo: rec.motivo, data: rec.data });#        if (typeof rec.transcript !== 'string') continue; vivas.push({ nome, sessao: donaDaMarca, global: false, motivo: rec.motivo, data: rec.data });#"
sabota "PLANO POR SESSAO plano escalado sem o transcript da dona" "const transcriptDaDona = typeof ctx.transcript === 'string' && path.isAbsolute(ctx.transcript) ? { transcript: ctx.transcript } : {};" "s#const transcriptDaDona = typeof ctx.transcript === 'string' && path.isAbsolute(ctx.transcript) ? { transcript: ctx.transcript } : {};#const transcriptDaDona = {};#"
sabota "PLANO POR SESSAO escalada sem a sessão dona" "  if (ctx && typeof ctx.sessao === 'string' && ctx.sessao) donaEscalada.sessao = ctx.sessao;" "s#^  if (ctx && typeof ctx.sessao === 'string' && ctx.sessao) donaEscalada.sessao = ctx.sessao;#  ;#"
sabota "PLANO POR SESSAO escalada sem o transcript da dona" "  if (ctx && typeof ctx.transcript === 'string' && path.isAbsolute(ctx.transcript)) donaEscalada.transcript = ctx.transcript;" "s#^  if (ctx && typeof ctx.transcript === 'string' && path.isAbsolute(ctx.transcript)) donaEscalada.transcript = ctx.transcript;#  ;#"

# SKILLS TODAS: a porta do balcão cobra as skills do Superpowers de cada etapa (tabela REGRAS em porta.mjs) e a do
# Agent cobra a skill do plano junto com dispatching-parallel-agents. Uma sabotagem por exigência.
sabota_porta "SKILLS TODAS principal registra sem a skill do plano" "principal: [[TDD], PLANO_EXEC], ajudante: [[TDD]] })" "s#principal: \[\[TDD\], PLANO_EXEC\]#principal: [[TDD]]#"
sabota_porta "SKILLS TODAS ajudante cobrado como principal" "const exigidas = ajudante ? regra.ajudante : regra.principal" "s#ajudante ? regra.ajudante : regra.principal#regra.principal#"
sabota_porta "SKILLS TODAS OU do plano sem subagent-driven-development" "const PLANO_EXEC = [SP + 'executing-plans', SP + 'subagent-driven-development']" "s#, SP + 'subagent-driven-development'\]#]#"
sabota_porta "SKILLS TODAS mesma resposta deixa de recusar" "    else if (midProprio !== null && !mids.some(m => m !== midProprio)) mesma.push(g)" "s#^    else if (midProprio !== null && !mids.some(m => m !== midProprio)) mesma.push(g)#    // (mesma resposta não conferida)#"
sabota_porta "SKILLS TODAS recusa cita só a primeira falta" "const nomes = gs => gs.map(g => g.join(' ou ')).join('; ')" "s#gs.map(g => g.join(' ou ')).join('; ')#gs[0].join(' ou ')#"
sabota_porta "SKILLS TODAS registrar_plano sem brainstorming" "paraTodos('registrar_plano', [[SP + 'brainstorming'], [SP + 'writing-plans']])" "s#\[\[SP + 'brainstorming'\], #[#"
sabota_porta "SKILLS TODAS registrar_plano sem writing-plans" "paraTodos('registrar_plano', [[SP + 'brainstorming'], [SP + 'writing-plans']])" "s#, \[SP + 'writing-plans'\]\]#]#"
sabota_porta "SKILLS TODAS ramo sem using-git-worktrees" "paraTodos('ramo', [[SP + 'using-git-worktrees']])" "s#^paraTodos('ramo', .*#//#"
sabota_porta "SKILLS TODAS juntar sem requesting-code-review" "paraTodos('juntar', [[SP + 'requesting-code-review']])" "s#^paraTodos('juntar', .*#//#"
sabota_porta "SKILLS TODAS enviar sem requesting-code-review" "paraTodos('enviar', [[SP + 'requesting-code-review'], [SP + 'finishing-a-development-branch']])" "s#^paraTodos('enviar', \[\[SP + 'requesting-code-review'\], #paraTodos('enviar', [#"
sabota_porta "SKILLS TODAS enviar sem finishing-a-development-branch" "paraTodos('enviar', [[SP + 'requesting-code-review'], [SP + 'finishing-a-development-branch']])" "s#, \[SP + 'finishing-a-development-branch'\]\]#]#"
sabota_porta "SKILLS TODAS abrir_pr sem finishing-a-development-branch" "for (const f of ['abrir_pr', 'juntar_principal']) paraTodos(f, [[SP + 'finishing-a-development-branch']])" "s#\['abrir_pr', 'juntar_principal'\]#['juntar_principal']#"
sabota_porta "SKILLS TODAS juntar_principal sem finishing-a-development-branch" "for (const f of ['abrir_pr', 'juntar_principal']) paraTodos(f, [[SP + 'finishing-a-development-branch']])" "s#\['abrir_pr', 'juntar_principal'\]#['abrir_pr']#"
sabota_porta "SKILLS TODAS livre consultar passa a exigir skill" "paraTodos('ramo', [[SP + 'using-git-worktrees']])" "s#^paraTodos('ramo', #paraTodos('consultar', [[TDD]]); &#"
sabota_porta "SKILLS TODAS livre estado passa a exigir skill" "paraTodos('ramo', [[SP + 'using-git-worktrees']])" "s#^paraTodos('ramo', #paraTodos('estado', [[TDD]]); &#"
sabota_porta "SKILLS TODAS livre estado_pr passa a exigir skill" "paraTodos('ramo', [[SP + 'using-git-worktrees']])" "s#^paraTodos('ramo', #paraTodos('estado_pr', [[TDD]]); &#"
sabota_porta "SKILLS TODAS livre pedir_decisao passa a exigir skill" "paraTodos('ramo', [[SP + 'using-git-worktrees']])" "s#^paraTodos('ramo', #paraTodos('pedir_decisao', [[TDD]]); &#"
sabota_porta "SKILLS TODAS livre avisar_coordenador passa a exigir skill" "paraTodos('ramo', [[SP + 'using-git-worktrees']])" "s#^paraTodos('ramo', #paraTodos('avisar_coordenador', [[TDD]]); &#"
sabota_porta "SKILLS TODAS recusa anterior gruda na ferramenta" "  const faltam = [], mesma = []" "s#^  const faltam = \[\], mesma = \[\]#&; if (fs.readFileSync(arq, 'utf8').includes('\"is_error\":true')) faltam.push(exigidas[0])#"
sabota_porta "SKILLS TODAS recusa cita também as que não faltam" "  if (faltam.length) nega('faltam Skills nesta sessão antes de ' + curto + ': ' + nomes(faltam) +" "s#': ' + nomes(faltam) +#': ' + nomes(exigidas) +#"
sabota_porta "SKILLS TODAS OU: alternativa na mesma resposta derruba a anterior" "    else if (midProprio !== null && !mids.some(m => m !== midProprio)) mesma.push(g)" "s#!mids.some(m => m !== midProprio)#mids.some(m => m === midProprio)#"
sabota_portaagent "SKILLS TODAS Agent sem a skill do plano" "const EXIGIDAS = [[SKILL], PLANO_EXEC]" "s#^const EXIGIDAS = \[\[SKILL\], PLANO_EXEC\]#const EXIGIDAS = [[SKILL]]#"
sabota_portaagent "SKILLS TODAS Agent sem dispatching-parallel-agents" "const EXIGIDAS = [[SKILL], PLANO_EXEC]" "s#^const EXIGIDAS = \[\[SKILL\], PLANO_EXEC\]#const EXIGIDAS = [PLANO_EXEC]#"
sabota_portaagent "SKILLS TODAS Agent OU do plano sem subagent-driven-development" "const PLANO_EXEC = [SP + 'executing-plans', SP + 'subagent-driven-development']" "s#, SP + 'subagent-driven-development'\]#]#"
sabota_portaagent "SKILLS TODAS Agent mesma resposta deixa de recusar" "    else if (midProprio !== null && !mids.some(m => m !== midProprio)) mesma.push(g)" "s#^    else if (midProprio !== null && !mids.some(m => m !== midProprio)) mesma.push(g)#    else {}#"
sabota_portaagent "SKILLS TODAS Agent recusa cita só a primeira falta" "  const nomes = gs => gs.map(g => g.join(' ou ')).join('; ')" "s#gs.map(g => g.join(' ou ')).join('; ')#gs[0].join(' ou ')#"
sabota_portaagent "SKILLS TODAS Agent ajudante ignora as skills do próprio arquivo" "    for (const [s, mids] of doAjudante.aceitas) aceitas.set(s, new Set([...(aceitas.get(s) || []), ...mids]))" "s#^    for (const \[s, mids\] of doAjudante.aceitas) .*#    // sabotado#"
sabota_portaagent "SKILLS TODAS Agent OU: alternativa na mesma resposta derruba a anterior" "    else if (midProprio !== null && !mids.some(m => m !== midProprio)) mesma.push(g)" "s#!mids.some(m => m !== midProprio)#mids.some(m => m === midProprio)#"
sabota_portaagent "SKILLS TODAS Agent recusa anterior gruda no Agent" "  const faltam = [], mesma = []" "s#^  const faltam = \[\], mesma = \[\]#&; if (fs.readFileSync(tp, 'utf8').includes('\"is_error\":true')) faltam.push(EXIGIDAS[0])#"
# USO NORMAL (Tarefa 5) — família "GITHUB LIVRE": a conferência pura da ferramenta github (no balcao.js), julgada por
# github_livre.test.js e, se ela não pegar, pelo balcão inteiro (provaGitHubLivre).
sabota_ghl 'GITHUB LIVRE canônico sem decodificar' 'try { c = decodeURIComponent(c) }' 's#try { c = decodeURIComponent(c) }#try { c = c }#'
sabota_ghl 'GITHUB LIVRE canônico sem minúscula' 'return { ok: true, canon: c.toLowerCase(), consulta' 's#canon: c.toLowerCase(), consulta#canon: c, consulta#'
sabota_ghl 'GITHUB LIVRE denylist sem contents' '/(contents|git/(refs|commits' 's#/(contents|git/(refs#/(git/(refs#'
sabota_ghl 'GITHUB LIVRE denylist sem git/refs' 'git/(refs|commits|trees|blobs|tags)' 's#git/(refs|commits|#git/(commits|#'
sabota_ghl 'GITHUB LIVRE sem pulls/N/merge' '  if (MERGE_PR.test(canon)) {' 's#if (MERGE_PR.test(canon)) {#if (false) {#'
sabota_ghl 'GITHUB LIVRE sem protection' 'branches/.+/protection|rulesets' 's#branches/\.+/protection|rulesets#rulesets#'
sabota_ghl 'GITHUB LIVRE sem /repositories/' '  /^\/repositories(\/|$)/' 's#^  /^\\/repositories#  /^\\/nada-repositories#'
sabota_ghl 'GITHUB LIVRE sem /graphql' '  /^\/graphql$/,' 's#^  /^\\/graphql\$/,#  /^\\/nada-graphql$/,#'
sabota_ghl 'GITHUB LIVRE repo da trava sensível à caixa' 'return { ok: true, canon: c.toLowerCase(), consulta' "s#canon: c.toLowerCase(), consulta#canon: c.split('/').map((s, i) => i === 3 ? s : s.toLowerCase()).join('/'), consulta#"
sabota_ghl 'GITHUB LIVRE @codex só no body' 'if (/@codex\b/i.test(texto) || /@codex\b/i.test(canon)) {' 's#test(texto) || /@codex#test(String((corpo \&\& corpo.body) || "")) || /@codex#'
sabota_ghl 'GITHUB LIVRE corte desligado' 'if (corpo.length > LIMITE_RESPOSTA) {' 's#if (corpo.length > LIMITE_RESPOSTA) {#if (false) {#'
sabota_ghl 'GITHUB LIVRE erro só a partir de 500' 'status === 0 || status >= 400 }' 's#status >= 400 }#status >= 500 }#'
sabota_ghl 'GITHUB LIVRE balcão chama fn sem a conferência de escrita' 'const m = motivoEscritaGitHub(metodo, c.canon, corpo, c.consulta);' 's#const m = motivoEscritaGitHub(metodo, c.canon, corpo, c.consulta);#const m = null;#'
# REVISÃO FINAL (uso normal): as defesas novas da conferência do GitHub livre.
sabota_ghl 'GITHUB LIVRE curl sem --globoff' "const args = ['-sS', '--globoff', '--proto'" "s#\['-sS', '--globoff', '--proto'#['-sS', '--proto'#"
sabota_ghl 'GITHUB LIVRE chaves e colchetes aceitos' 'if (/[{}[\]]/.test(c)) return' 's#if (/\[{}\[\\\]\]/.test(c)) return#if (false) return#'
sabota_ghl 'GITHUB LIVRE @codex na consulta ignorado' "if (/@codex\b/i.test(String(consulta))) texto += ' @codex'" 's#if (/@codex\\b/i.test(String(consulta)))#if (false)#'
sabota_ghl 'GITHUB LIVRE sem merge-upstream' 'merges|merge-upstream|pulls' 's#merges|merge-upstream|pulls#merges|pulls#'
# USONORMAL2 (lista do permitido): status, check-run e deploy liberados têm de morder; e o PR fechado pelo caminho de issue, e campo fora da lista.
for alvo in statuses check-runs deployments; do
  sabota_ghl "GITHUB LIVRE lista libera POST $alvo" 'const item = PERMITIDO.find(' "s#const item = PERMITIDO.find(#const item = (/[/]$alvo([/]|\$)/.test(canon) ? [{ nome: 'sab', metodos: [m], re: /./, campos: new Proxy({}, { get: () => true }) }] : PERMITIDO).find(#"
done
sabota_ghl 'GITHUB LIVRE fecha PR pelo caminho de issue' 'if (v.json.pull_request) return recusa(' 's#if (v.json.pull_request) return recusa(#if (false) return recusa(#'
sabota_ghl 'GITHUB LIVRE campo fora da lista aceito' "if (!regra || (typeof regra === 'function' && !regra(v)))" "s#if (!regra || (typeof regra === 'function' \&\& !regra(v)))#if (typeof regra === 'function' \&\& !regra(v))#"
sabota_ghl 'GITHUB LIVRE consulta em escrita aceita' "if (String(consulta) !== '') return 'RECUSADO: consulta_em_escrita" "s#if (String(consulta) !== '') return 'RECUSADO: consulta_em_escrita#if (false) return 'RECUSADO: consulta_em_escrita#"
sabota_ghl 'GITHUB LIVRE campo herdado do prototipo aceito' 'const regra = Object.hasOwn(item.campos, k) ? item.campos[k] : undefined' 's#const regra = Object.hasOwn(item.campos, k) ? item.campos\[k\] : undefined#const regra = item.campos[k]#'
sabota_ghl 'GITHUB LIVRE draft so pelo REST' "Object.hasOwn(corpo, 'draft')) {" "s#Object.hasOwn(corpo, 'draft')) {#Object.hasOwn(corpo, 'draft') \&\& false) {#"
# 2ª revisão do uso-normal (643e9a9): PATCH de comentário lê o autor antes; de bot é recusado; ilegível recusa sem escrever.
sabota_ghl 'GITHUB LIVRE comentario de bot editável' "if (v.json.user.type === 'Bot' || " "s#if (v.json.user.type === 'Bot' || #if (false) if (v.json.user.type === 'Bot' || #"
sabota_ghl 'GITHUB LIVRE comentario de bot só pelo type' '/i.test(v.json.user.login)) {' 's#/i.test(v.json.user.login)) {#/i.test(String())) {#'
sabota_ghl 'GITHUB LIVRE comentario de bot ilegível escreve' "return recusa('comentario_nao_conferido" "s#return recusa('comentario_nao_conferido#if (0) return recusa('comentario_nao_conferido#; s#if (v.json.user.type === 'Bot' || /#if (v.json \&\& v.json.user \&\& v.json.user.type === 'Bot' || v.json \&\& v.json.user \&\& /#"
# USO NORMAL (Tarefa 5) — família "PORTA LEITOR": o passe livre de web-fetch/claude-code-guide na porta do Agent.
sabota_portaagent 'PORTA LEITOR general-purpose vira leitor' "const LEITORES = new Set(['web-fetch', 'claude-code-guide'])" "s#'claude-code-guide'])#'claude-code-guide', 'general-purpose'])#"
sabota_portaagent 'PORTA LEITOR tipo lido de ent.subagent_type' "ent.tool_input.subagent_type : undefined" 's#const tipo = ent.tool_input#const tipo = ent.subagent_type ?? (ent.tool_input#; s#subagent_type : undefined$#subagent_type : undefined)#'
sabota_portaagent 'PORTA LEITOR redefinido sempre falso' 'function redefinido(nome, cwd, env) {' 's#function redefinido(nome, cwd, env) {#function redefinido(nome, cwd, env) { return false#'
sabota_portaagent 'PORTA LEITOR sem subir aos ancestrais' 'if (path.dirname(d) === d) break }' 's#if (path.dirname(d) === d) break }#break }#'
sabota_portaagent 'PORTA LEITOR sem HOME' 'if (env.HOME) pastas.push' 's#if (env.HOME) pastas.push#if (false) pastas.push#'
sabota_portaagent 'PORTA LEITOR sem CLAUDE_CONFIG_DIR' 'if (env.CLAUDE_CONFIG_DIR) pastas.push' 's#if (env.CLAUDE_CONFIG_DIR) pastas.push#if (false) pastas.push#'
sabota_portaagent 'PORTA LEITOR nome de arquivo comparado com caixa' 'if (n.slice(0, -3).toLowerCase() === alvo) return true' 's#n.slice(0, -3).toLowerCase() === alvo#n.slice(0, -3) === alvo#'
sabota_portaagent 'PORTA LEITOR name: comparado com caixa' 'if (nm !== null && nm.toLowerCase() === alvo) return true' 's#nm.toLowerCase() === alvo#nm === alvo#'
sabota_portaagent 'PORTA LEITOR name duvidoso não conta' '        if (nm === DUVIDOSO) return true' 's#if (nm === DUVIDOSO) return true#if (nm === DUVIDOSO) continue#'
sabota_portaagent 'PORTA LEITOR name com resto aceito' "const m = /^name:[ \t]*(?:" 's#)\[ \\t\]\*\$/.exec(l)#)/.exec(l)#'
# 2ª revisão do uso-normal (0a24a1f): front-matter por lista do permitido. Revisão final (532cb6a): só "---" na coluna 0 fecha.
sabota_portaagent 'PORTA LEITOR lista aceita linha fora do formato' '    if (!k) return DUVIDOSO' 's#^    if (!k) return DUVIDOSO#    if (!k) continue#'
sabota_portaagent 'PORTA LEITOR lista aceita raiz recuada' '{ if (chaves === 0) return DUVIDOSO; continue }' 's#{ if (chaves === 0) return DUVIDOSO; continue }#{ continue }#'
sabota_portaagent 'PORTA LEITOR lista chave com caixa ignorada' "if (k[1].toLowerCase() !== 'name') continue" "s#if (k\[1\].toLowerCase() !== 'name') continue#if (k[1] !== 'name') continue#"
sabota_portaagent 'PORTA LEITOR coluna 0: "---" recuado fecha' "    if (l.trim() === '---') return DUVIDOSO" "s#^    if (l.trim() === '---') return DUVIDOSO#    if (l.trim() === '---') break#"

# v10 A (item 2): modelo efetivo do revisor. Uma sabotagem por regra; mordida = revisor_resposta.test.js.
sabota_resp 'v10 A modelo efetivo não conferido' 'if (usados.length !== 1 || usados[0] !== MODELO_REVISOR) {' 's#if (usados.length !== 1 || usados\[0\] !== MODELO_REVISOR) {#if (false) {#'
sabota_resp 'v10 A modelo a mais aceito' 'if (usados.length !== 1 || usados[0] !== MODELO_REVISOR) {' 's#if (usados.length !== 1 || usados\[0\] !== MODELO_REVISOR) {#if (!usados.includes(MODELO_REVISOR)) {#'
sabota_resp 'v10 A outro modelo aceito' 'if (usados.length !== 1 || usados[0] !== MODELO_REVISOR) {' 's#if (usados.length !== 1 || usados\[0\] !== MODELO_REVISOR) {#if (usados.length !== 1) {#'
sabota_resp 'v10 A modelo efetivo ausente ou vazio aceito' 'if (usados.length !== 1 || usados[0] !== MODELO_REVISOR) {' 's#if (usados.length !== 1 || usados\[0\] !== MODELO_REVISOR) {#if (usados.length \&\& (usados.length !== 1 || usados[0] !== MODELO_REVISOR)) {#'
sabota_resp 'v10 A recusa sem a causa modelo_efetivo' "indisponivel('modelo_efetivo: modelUsage traz '" "s#'modelo_efetivo: modelUsage traz '#'modelUsage traz '#"
# v10 A (item 6): Superpowers nova sem uma das Skills cobradas; mordida = kit_nuvem/testes/t6_versao.sh.
sabota_spver 'v10 A Skill using-superpowers não cobrada' 'SKILLS_DA_TRAVA="using-superpowers brainstorming' 's#^SKILLS_DA_TRAVA="using-superpowers #SKILLS_DA_TRAVA="#'
sabota_spver 'v10 A Skill writing-plans não cobrada' 'brainstorming writing-plans using-git-worktrees' 's#^\(SKILLS_DA_TRAVA=.*\) writing-plans #\1 #'
sabota_spver 'v10 A volta à lista de 5 da v9' 'for s in $SKILLS_DA_TRAVA; do' 's#for s in $SKILLS_DA_TRAVA; do#for s in test-driven-development systematic-debugging receiving-code-review requesting-code-review verification-before-completion; do#'
# v10 D
# D1: enviar nunca escreve no alvo, em main nem em master, e manda o SHA lido.
sabota "v10 D1 enviar aceita o ramo alvo" "if ([cfgAlvo(), 'main', 'master'].includes(atual)) {" "s#if (\[cfgAlvo(), 'main', 'master'\].includes(atual)) {#if (['main', 'master'].includes(atual)) {#"
sabota "v10 D1 enviar aceita main fora do alvo" "if ([cfgAlvo(), 'main', 'master'].includes(atual)) {" "s#if (\[cfgAlvo(), 'main', 'master'\].includes(atual)) {#if ([cfgAlvo(), 'master'].includes(atual)) {#"
sabota "v10 D1 enviar aceita master" "if ([cfgAlvo(), 'main', 'master'].includes(atual)) {" "s#if (\[cfgAlvo(), 'main', 'master'\].includes(atual)) {#if ([cfgAlvo(), 'main'].includes(atual)) {#"
sabota "v10 D1 enviar manda o nome do ramo" "'origin', sha + ':refs/heads/' + atual]" "s#'origin', sha + ':refs/heads/' + atual\]#'origin', 'refs/heads/' + atual + ':refs/heads/' + atual]#"
# D2: consultar e testes sem a rede da máquina, com o localhost deles.
sabota "v10 D2 consultar com a rede da máquina" "'--kill-child', '--net', '--mount', '--'," "s#'--kill-child', '--net', '--mount', '--',#'--kill-child', '--mount', '--',#"
sabota "v10 D2 localhost fica desligado" "echo 1 > /sys/class/net/lo/flags;" "s#echo 1 > /sys/class/net/lo/flags;#true;#"
# D3: cada sessão do intervalo verificou depois do último trabalho dela; o Stop de uma não cobre a outra.
sabota_entr "v10 D3 entrega sem conferir o Stop" "  await conferirStop(deps, commits, protege, faltas);" "s#  await conferirStop(deps, commits, protege, faltas);#  void 0;#"
sabota_entr "v10 D3 uma sessão limpa libera as outras" "    if (!r || r.ok !== true) recusaStop(" "s#    if (!r || r.ok !== true) recusaStop(#    if (r \&\& r.ok) return; if (sessao === 'zz') recusaStop(#"
sabota_entr "v10 D3 verificação antiga vale" "    const r = (await deps.stopLimpo())({ transcript, aposMs });" "s#({ transcript, aposMs });#({ transcript, aposMs: 0 });#"
sabota_entr "v10 D3 conversa ausente vale" "if (naoExiste(transcript)) { falta(" "s#if (naoExiste(transcript)) { falta('não tem a conversa legível: ' + transcript); continue; }#if (naoExiste(transcript)) continue;#"
# D4: a proteção por sandbox, exigência por exigência.
sabota_entr "v10 D4 forma B não existe" "  const protege = p => semEscrita" "s#  const protege = p => semEscrita#  const protege = p => false \&\& semEscrita#"
sabota_entr "v10 D4 sandbox desligado aceito" "'sandbox ligado': sb.enabled === true" "s#'sandbox ligado': sb.enabled === true#'sandbox ligado': true#"
sabota_entr "v10 D4 escape aceito" "sb.allowUnsandboxedCommands === false," "s#sb.allowUnsandboxedCommands === false,#true,#"
sabota_entr "v10 D4 sem failIfUnavailable aceito" "sb.failIfUnavailable === true," "s#sb.failIfUnavailable === true,#true,#"
sabota_entr "v10 D4 excludedCommands aceito" "(Array.isArray(sb.excludedCommands) && !sb.excludedCommands.length)" "s#(Array.isArray(sb.excludedCommands) \&\& !sb.excludedCommands.length)#true#"
sabota_entr "v10 D4 só denyWrite basta" "&& negaEdit.some(r => r.test(p));" "s#\&\& negaEdit.some(r => r.test(p));#;#"
sabota_entr "v10 D4 só Edit negado basta" "semEscrita.some(d => dentro(p, d)) &&" "s#semEscrita.some(d => dentro(p, d)) \&\&##"
sabota_entr "v10 D4 despacho de outro balcão aceito" "fs.realpathSync(m[1]) === fs.realpathSync(deps.balcaoJs)" "s#fs.realpathSync(m\[1\]) === fs.realpathSync(deps.balcaoJs)#true#"
sabota_entr "v10 D4 sem o gancho do Stop aceito" "gancho('Stop', [], porta('porta_stop'))" "s#gancho('Stop', \[\], porta('porta_stop'))#true#"
sabota_entr "v10 D4 conversa desprotegida aceita" "    if (!protege(transcript)) recusa(" "s#    if (!protege(transcript)) recusa(#    if (false) recusa(#"
# M1: o gancho é o do kit, comando inteiro; o GitHub fica negado ao Bash.
sabota_entr "v10 M1 gancho com comando a mais no começo aceito" "COMANDO_DO_KIT = /^(?:PORTA_" "s#COMANDO_DO_KIT = /^(?:PORTA_#COMANDO_DO_KIT = /(?:PORTA_#"
sabota_entr "v10 M1 gancho com comando a mais no fim aceito" "exit 2; \\})\$/;" "s#exit 2; \\\\})\\\$/;#exit 2; \\\\})/;#"
sabota_entr "v10 M1 gancho async aceito" "!h.async && " "s#!h.async \&\& ##"
sabota_entr "v10 M1 gancho asyncRewake aceito" "!h.asyncRewake && " "s#!h.asyncRewake \&\& ##"
sabota_entr "v10 M1 GitHub aberto ao Bash aceito" ".every(d => lista(objeto(sb.network).deniedDomains).includes(d))" "s#\['github.com', '\*.github.com'\].every(d => lista(objeto(sb.network).deniedDomains).includes(d))#true#"
# M2 a M4: a recusa diz o próximo passo.
sabota_entr "v10 M2 desde_invalido sem próximo passo" "Próximo passo: avise o coordenador; ele confere" "s#Próximo passo: avise o coordenador; ele confere#Ele confere#"
sabota "v10 M3 primeiro uso do publicar sem explicação" "(desde ? consertoDaCorrente(H)" "s#(desde ? consertoDaCorrente(H)#(true ? consertoDaCorrente(H)#"
sabota "v10 M4 RED não avisa da internet desligada" "const REDE_NOS_TESTES = ' Se" "s#^const REDE_NOS_TESTES = .*#const REDE_NOS_TESTES = '';#"
# D5: só vale a prova íntegra do balcão, e ela cobre só até o commit dela.
sabota "v10 D5 prova editada vale" "|| c.created_at !== c.updated_at) continue;" "s#|| c.created_at !== c.updated_at) continue;#) continue;#"
sabota "v10 D5 prova de outro autor vale" 'c.user.login !== quem' 's#c\.user\.login !== quem#false#'
sabota "v10 D5 prova de outro SHA vale" "&& p.head === sha" "s#&& p.head === sha##"
sabota "v10 D5 prova de outro alvo vale" "&& p.alvo === cfgAlvo()" "s#&& p.alvo === cfgAlvo()##"
sabota "v10 D5 prova de outro projeto vale" "&& p.projeto === NOME_CONFIG" "s#&& p.projeto === NOME_CONFIG##"
sabota "v10 D5 prova de merge vale no envio" "p.tipo === tipo" "s#p.tipo === tipo#true#"
sabota "v10 D5 prova com texto a mais vale" "&& !RE_ASSINATURA.test(resto.join('\\n'))" "s#&& !RE_ASSINATURA.test(resto.join('[^']*'))#\&\& false#"
sabota "v10 D5 prova com a assinatura da nuvem não vale" "&& !RE_ASSINATURA.test(resto.join('\\n'))" "s#&& !RE_ASSINATURA.test(resto.join('[^']*'))##"
sabota "v10 D5 envio não grava a prova" "await gravarProva(gh, provaDe('envio', x, sessoes));" "s#await gravarProva(gh, provaDe('envio', x, sessoes));#;#"
sabota_entrbal "v10 D5 prova que começa depois da base vale" "!provas.some(p => ancestral(deps, p.base, base))" "s#!provas.some(p => ancestral(deps, p.base, base))#!provas.length#"
sabota_ghl "v10 D5 github escreve a marca da prova" "texto.includes('BALCAO-PROVA')" "s#texto.includes('BALCAO-PROVA')#false#"
# P2: a prova só supre o que NÃO EXISTE aqui; material presente que diz não é final.
sabota_entrbal "v10 P2 prova vence o Stop ruim" "const recusaStop = porque => recusa('sem_verificacao', texto(porque));" "s#const recusaStop = porque => recusa('sem_verificacao', texto(porque));#const recusaStop = porque => ausente(faltas, dela.map(c => c.sha), 'sem_verificacao', texto(porque));#"
sabota_entrbal "v10 P2 prova vence o despacho que não casa" "if (reg.session_id !== sessao) sem(" "s#if (reg.session_id !== sessao) sem(#if (reg.session_id !== sessao) return falta(#"
# I4 da 3ª revisão: registro ilegível em usados/ não é ausência.
sabota_entrbal "v10 I4 registro ilegível vale como ausente" "if (!reg && ilegivel.length) recusaStop(" "s#if (!reg \&\& ilegivel.length) recusaStop(#if (false) recusaStop(#"
sabota_entrbal "v10 I4 registro inválido vale como ausente" "if (r) return r; } catch (e)" "s#if (r) return r; } catch (e)#return r; } catch (e)#"
sabota_entrbal "v10 I4 erro de leitura vale como ausente" "if (e.code === 'ENOENT') return null; }" "s#if (e.code === 'ENOENT') return null; }#return null; }#"
sabota_entrbal "v10 M2 só a primeira prova do commit conta" "!provas.some(p => ancestral(" "s#!provas.some(p => #!provas.slice(0, 1).some(p => #"
sabota_entrbal "v10 P2 prova vence o parecer inválido" "if (parecer && naoExiste(" "s#if (parecer \&\& naoExiste(path.join(deps.pareceres, parecer + '.json')))#if (parecer)#"
sabota_entrbal "v10 P2 falta sem prova vale" "if (faltas.length && !(provaEm && await provaCobre(" "s#if (faltas.length \&\& !(provaEm \&\& await provaCobre(deps, faltas, { base, head, provaEm }))) throw faltas\[0\];##"
sabota_entrbal "v10 P2 prova cobre commit que veio depois dela" "return faltas.every(" "s#return faltas.every(f => f.commits.every(c => cobertos.has(c)));#return true;#"
sabota "v10 P2 prova que não casa com os commits vale" '&& provaCasa(p, sha, git)) provas.push(p);' 's#&& provaCasa(p, sha, git)) provas\.push(p);#) provas.push(p);#'
sabota "v10 P2 prova com pareceres trocados vale" "[p.sessoes, p.pareceres]" "s#\[p.sessoes, p.pareceres\]) === JSON.stringify(\[c.sessoes, c.pareceres\])#[p.sessoes]) === JSON.stringify([c.sessoes])#"
sabota "v10 P2 prova com sessões trocadas vale" "[p.sessoes, p.pareceres]" "s#\[p.sessoes, p.pareceres\]) === JSON.stringify(\[c.sessoes, c.pareceres\])#[p.pareceres]) === JSON.stringify([c.pareceres])#"
# D6: o juntar decide sobre a árvore do merge; o publicar exige a prova dele.
sabota "v10 D6 juntar sem a decisão" '({ sessoes } = await require('\''./entregar'\'').decidir(x.deps, { ...x, provaEm: provasDoRamo(gh, x.deps.git, dono), arvore }));' 's#({ sessoes } = await require('\''\./entregar'\'')\.decidir(x\.deps, { \.\.\.x, provaEm: provasDoRamo(gh, x\.deps\.git, dono), arvore }));#sessoes = [];#'
sabota "v10 D6 testa o ramo e não a junção" 'provaEm: provasDoRamo(gh, x.deps.git, dono), arvore }' 's#provaEm: provasDoRamo(gh, x\.deps\.git, dono), arvore }#provaEm: provasDoRamo(gh, x.deps.git, dono) }#'
sabota "v10 D6 merge diferente do conferido ganha prova" "[M, x.ponta, H].join(' ')" "s#!== \[M, x.ponta, H\].join(' ') || git('rev-parse', M + '^{tree}').trim() !== arvore#=== ''#"
sabota "v10 D6 publicar sem a prova do merge" "if (semConferir) return recusaS(" "s#if (semConferir) return recusaS(#if (false) return recusaS(#"
sabota "v10 D6 registro sem prova vale" "filter(l => l && l.prova === true)" "s#filter(l => l \&\& l.prova === true)#filter(l => l)#"
sabota "v10 I3 alvo reescrito trava o ramo" "'origin', '+refs/heads/' + alvo + ':refs/remotes/origin/' + alvo]," "/raso ? /s#'+refs/heads/' + alvo#'refs/heads/' + alvo#"
# P1c/P1d: o alvo só se move da ponta conferida para a árvore testada.
sabota "v10 I2 push com force puro no lugar do lease" "'--force-with-lease=refs/heads/' + alvo + ':' + ponta," "s#'--force-with-lease=refs/heads/' + alvo + ':' + ponta,#'--force',#"
sabota "v10 I2 push sem lease" "'--force-with-lease=refs/heads/' + alvo + ':' + ponta," "s#'--force-with-lease=refs/heads/' + alvo + ':' + ponta, ##"
sabota "v10 P1c push do merge com force" "M + ':refs/heads/' + alvo]" "s#M + ':refs/heads/' + alvo\]#'+' + M + ':refs/heads/' + alvo]#"
sabota "v10 P1c merge montado com outra árvore" "git('commit-tree', arvore, '-p', ponta" "s#git('commit-tree', arvore, '-p', ponta#git('commit-tree', ponta + '^{tree}', '-p', ponta#"
sabota "v10 P1c alvo que andou vira falha comum" "if (agora !== ponta) andou(agora);" "/^  if (agora !== ponta) andou(agora);/d"
sabota "v10 P1c push cortado depois de mover o alvo dado por perdido" "'--not', agora).trim() === '') return M;" "s#'--not', agora).trim() === '') return M;#'--not', agora).trim() === 'x') return M;#"
sabota "v10 P1c não avisa que o PR ficou aberto" "if (!await prMarcado(gh, pr.number))" "s#if (!await prMarcado(gh, pr.number))#if (false)#"
sabota "v10 P1d push tentado num alvo protegido" "if (fechado) protegido(" "s#if (fechado) protegido(#if (false) protegido(#"
sabota "v10 P1d protegido com verificações por regra passa" 'b.json.protected || regras.length > 0;' 's#b\.json\.protected || regras\.length > 0;#(b.json.protected || regras.length > 0) \&\& !regras.some(x => x.type === '\''required_status_checks'\'');#'
sabota "v10 P1d protegido com verificações clássicas passa" 'b.json.protected || regras.length > 0;' 's#b\.json\.protected || regras\.length > 0;#(b.json.protected \&\& !b.json.protection.required_status_checks.contexts.length) || regras.length > 0;#'
sabota "v10 P1d ramo protegido clássico não conta" 'b.json.protected || regras.length > 0;' 's#b\.json\.protected || regras\.length > 0;#regras.length > 0;#'
sabota "v10 P1d regra do repositório não conta como proteção" 'b.json.protected || regras.length > 0;' 's#b\.json\.protected || regras\.length > 0;#b.json.protected;#'
sabota "v10 P1d proteção ilegível vale como sem proteção" "catch (e) { protegido('não consegui ler no GitHub a proteção" "s#catch (e) { protegido('não consegui ler no GitHub a proteção.*#catch (e) { fechado = false; }#"
sabota "v10 P1d merge pedido à API antes de recusar" "if (fechado) protegido(" "s#if (fechado) protegido(#if (fechado) await chamarGitHub(gh, 'PUT', caminhoRepo(gh) + '/pulls/' + pr.number + '/merge', { sha: H }); if (fechado) protegido(#"
sabota "v10 P1d recusa sem dizer que o trabalho está pronto" "o trabalho foi conferido e está pronto no PR" "s#o trabalho foi conferido e está pronto no PR#não dá para juntar o PR#"
# I1 da 3ª revisão: o PR relido logo antes de mover.
sabota "v10 I1 push sem reler o PR" "  await conferirPrAgora(gh, pr.number, H, ponta);" "s#^  await conferirPrAgora(gh, pr.number, H, ponta);##"
sabota "v10 I1 PR fechado junta" "if (a.state !== 'open') recusaPr(" "s#if (a.state !== 'open') recusaPr(#if (false) recusaPr(#"
sabota "v10 I1 rascunho junta" "if (a.draft !== false) recusaPr(" "s#if (a.draft !== false) recusaPr(#if (false) recusaPr(#"
sabota "v10 I1 base trocada junta" "a.base.ref !== alvo) recusaPr(" "s#if (!a.base || a.base.ref !== alvo) recusaPr(#if (false) recusaPr(#"
sabota "v10 I1 cabeça trocada junta" "a.head.sha !== H) recusaPr(" "s#if (!a.head || a.head.sha !== H) recusaPr(#if (false) recusaPr(#"


# I1: o alvo é uma corrente.
# P1a: corrente quebrada recusa antes de mover o alvo.
sabota "v10 P1a corrente quebrada junta assim mesmo" "if (fora) return recusaS('corrente_quebrada" "s#if (fora) return recusaS('corrente_quebrada#if (false) return recusaS('corrente_quebrada#"
sabota "v10 P1a a recusa não cita os commits que entraram por fora" "sem conferência do juntar_principal:\\n' + fora + '\\nNada juntado" "s#juntar_principal:\\\\n' + fora + '\\\\nNada juntado#juntar_principal.\\\\nNada juntado#"
sabota "v10 P1a a recusa não explica a primeira junção" "(x.config.cfg.desde === undefined ?" "s#(x.config.cfg.desde === undefined ?#(false ?#"
sabota "v10 P1a o conserto manda trocar o desde em vez de acrescentar" "e ACRESCENTA ' + ponta" "s#e ACRESCENTA ' + ponta#e troca por ' + ponta#"
sabota "v10 I1 enviar não avisa da corrente quebrada" 'if (fora) texto += ' 's#if (fora) texto += #if (false) texto += #'
sabota "v10 I1 o desde não vale como ponto revisado" "if (pontos.includes(sha) || daqui.has(sha)" "s#if (pontos.includes(sha) || daqui.has(sha)#if (daqui.has(sha)#"
sabota "v10 I1 lista sem limite" "if (fora.length === 5) {" "s#if (fora.length === 5) {#if (false) {#"
# D7: desde.
sabota_entr "v10 D7 desde fora da história aceito" "if (!noRamo.length) recusa('desde_invalido'" "s#if (!noRamo.length) recusa('desde_invalido'.*#if (!noRamo.length) return base;#"
sabota_entr "v10 D7 ramo aberto antes do desde fica preso" "if (!noRamo.length && ponta && " "s#if (!noRamo.length \&\& ponta \&\& #if (false \&\& #"
sabota_entr "v10 D7 desde fora do alvo vale" "&& ponta && pontos.some(d => ancestral(deps, d, ponta))" "s#\&\& ponta \&\& pontos.some(d => ancestral(deps, d, ponta))#\&\& ponta#"
sabota_entr "v10 D7 desde ignorado" "  return desde;" "s#  return desde;#  return base;#"
# Corrente protegida (Auditor, 24/12): CP1 = provaProtegidaMerge, CP2 = provaProtegidaRevisao, CP3 = provaProtegidaSequencia.
sabota "v10 CP1 C1 aceita três pais" 'if (!H || mais.length) return' 's#if (!H || mais\.length) return#if (!H) return#'
sabota "v10 CP1 C1 squash sem o motivo dele" 'if (!H || mais.length) return' 's#if (!H || mais\.length) return#if (mais.length) return#'
sabota "v10 CP1 C1 não confere o primeiro pai" 'if (!motivo) continue;' 's#if (!motivo) continue;#if (!motivo) break;#'
sabota "v10 CP1 C2 aceita sem prova de envio" 'if (!(await lerProvas(gh, H, '\''envio'\'', git, dono)).some(cobre)) return' 's#if (!(await lerProvas(gh, H, '\''envio'\'', git, dono))\.some(cobre)) return#if (false) return#'
sabota "v10 CP1 C2 prova que não cobre tudo" '(await lerProvas(gh, H, '\''envio'\'', git, dono)).some(cobre)' 's#(await lerProvas(gh, H, '\''envio'\'', git, dono))\.some(cobre)#(await lerProvas(gh, H, '\''envio'\'', git, dono)).length#'
sabota "v10 CP1 C3 aceita junção editada à mão" 'if (arvore !== git('\''rev-parse'\'', M + '\''^{tree}'\'').trim()) return' 's#if (arvore !== git('\''rev-parse'\'', M + '\''\^{tree}'\'')\.trim()) return#if (false) return#'
sabota "v10 CP1 C4 aceita alvo sem obrigatórias" 'if (!exigidas.length) return' 's#if (!exigidas\.length) return#if (false) return#'
sabota "v10 CP1 C4 ignora a regra do repositório" 'for (const r of regras) if (r.type === '\''required_status_checks'\'')' 's#for (const r of regras) if (r\.type === '\''required_status_checks'\'')#for (const r of regras) if (false)#'
sabota "v10 CP1 C5 PR não integrado" 'pr.merged !== true || ' 's#pr\.merged !== true || ##'
sabota "v10 CP1 C5 PR integrado em outro commit" '.filter(p => p && p.merge_commit_sha === M)' 's#\.filter(p => p && p\.merge_commit_sha === M)#.filter(p => p)#'
sabota "v10 CP1 C5 dois PRs no mesmo commit" 'prs.length === 1 && await lerUm' 's#prs\.length === 1 && await lerUm#prs.length \&\& await lerUm#'
sabota "v10 CP1 C5 outro alvo" ' || pr.base.ref !== alvo || !casa(pr.head)' 's# || pr\.base\.ref !== alvo || !casa(pr\.head)# || !casa(pr.head)#'
sabota "v10 CP1 C5 outra cabeça" '|| !casa(pr.head) || pr.head.sha !== H)' 's#|| !casa(pr\.head) || pr\.head\.sha !== H)#|| !casa(pr.head))#'
sabota "v10 CP1 C5 aceita fork" '|| !casa(pr.head) || pr.head.sha !== H)' 's#|| !casa(pr\.head) || pr\.head\.sha !== H)#|| pr.head.sha !== H)#'
sabota "v10 CP2 C6 obrigatória ausente passa" 'if (!cs.length && !ss.length) return' 's#if (!cs\.length && !ss\.length) return#if (false) return#'
sabota "v10 CP2 C6 vale a evidência mais velha" 'return antes && ok(antes) && ok(l[0]) ? antes : null;' 's#return antes && ok(antes) && ok(l\[0\]) ? antes : null;#return l.reverse().find(ok);#'
sabota "v10 CP2 C6 success depois do merge conta" 'l.find(x => Date.parse(x[quando]) <= fim)' 's#l\.find(x => Date\.parse(x\[quando\]) <= fim)#l[0]#'
sabota "v10 CP2 C6 ignora o que mudou depois do merge" 'ok(antes) && ok(l[0]) ? antes' 's#ok(antes) && ok(l\[0\]) ? antes#ok(antes) ? antes#'
sabota "v10 CP2 C6 check de qualquer app" '!x.app || x.app.id !== ACTIONS.app || runDe(x)' 's#!x\.app || x\.app\.id !== ACTIONS\.app || runDe(x)#runDe(x)#'
sabota "v10 CP2 C6 nome repetido em outro workflow" ' || runDe(x).path !== run.path)' 's# || runDe(x)\.path !== run\.path)#)#'
sabota "v10 CP2 C6 check sem job de verdade" 'if (!job || job.run_id !== run.id || job.head_sha !== H || !await doAlvo(run)) return' 's#if (!job || job\.run_id !== run\.id || job\.head_sha !== H || !await doAlvo(run)) return#if (!await doAlvo(run)) return#'
sabota "v10 CP2 C6 workflow mexido pelo PR" ' || blob !== no(M, p)) return false;' 's# || blob !== no(M, p)) return false;#) return false;#'
sabota "v10 CP2 C6 app exigido desconhecido passa" 'if (![undefined, null, -1, ACTIONS.app].includes(app)) return' 's#if (!\[undefined, null, -1, ACTIONS\.app\]\.includes(app)) return#if (false) return#'
sabota "v10 CP2 C6 status de qualquer criador" 'if (!s.creator || s.creator.login !== ACTIONS.login || s.creator.id !== ACTIONS.id) return' 's#if (!s\.creator || s\.creator\.login !== ACTIONS\.login || s\.creator\.id !== ACTIONS\.id) return#if (false) return#'
sabota "v10 CP2 C6 status sem execução do alvo" 'if (!perto.some(' 's#if (!perto\.some(#if (perto \&\& false \&\& !perto.some(#'
sabota "v10 CP2 C6 execução com código do PR explica o status" 'r.event === '\''pull_request_target'\'' && r.head_sha === H' 's#r\.event === '\''pull_request_target'\'' && r\.head_sha === H#r.head_sha === H#'
sabota "v10 CP2 C6 workflow que não cita o contexto" ' && cita(r.path)))' 's# && cita(r\.path)))#))#'
sabota "v10 CP2 C6 Codex não conta" 'return v.tipo === '\''SEM ACHADOS'\'' && v.primeiro <= fim ? '\'''\''' 's#return v\.tipo === '\''SEM ACHADOS'\'' && v\.primeiro <= fim ? '\'''\''#return true ? '\'''\''#'
sabota "v10 CP2 C6 Codex só depois do merge conta" 'v.tipo === '\''SEM ACHADOS'\'' && v.primeiro <= fim' 's#v\.tipo === '\''SEM ACHADOS'\'' && v\.primeiro <= fim#v.tipo === '\''SEM ACHADOS'\''#'
sabota "v10 CP3 GitHub fora do ar vira recusa final" 'if (r.status !== 200 || !r.json) throw new Error(motivoGitHub(r));' 's#if (r\.status !== 200 || !r\.json) throw new Error(motivoGitHub(r));#if (r.status !== 200 || !r.json) return null;#'
sabota "v10 CP3 alvo_protegido sem dizer de quem é o clique" 'O clique para juntar no GitHub é do Ewerton' 's#O clique para juntar no GitHub é do Ewerton#Junte no GitHub#'
# Revisão de 24/12: CP4 = provaProtegidaHostil, CP5 = provaProtegidaOrigem, CP6 = provaProtegidaEnvio.
sabota "v10 CP4 corrente lida do .git da raiz" 'return { git: (...args) => String(novo(args)), fim };' 's#return { git: (\.\.\.args) => String(novo(args)), fim };#return { git, fim };#'
sabota "v10 CP4 juntar com a junção do .git da raiz" 'arvore = x.deps.git('\''merge-tree'\''' 's#arvore = x\.deps\.git('\''merge-tree'\''#arvore = git('\''merge-tree'\''#'
sabota "v10 CP4 junção adulterada não recusa" 'if (local !== arvore) recusaDecisao(' 's#if (local !== arvore) recusaDecisao(#if (false) recusaDecisao(#'
sabota "v10 CP4 história rasa não busca o resto" 'if (git('\''rev-parse'\'', '\''--is-shallow-repository'\'').trim() === '\''true'\'') await buscarAlvo(alvo);' 's#if (git('\''rev-parse'\'', '\''--is-shallow-repository'\'')\.trim() === '\''true'\'') await buscarAlvo(alvo);##'
sabota "v10 CP4 pasta neutra fica no disco" ''\''balcao-neutro-'\'')), fim = () => fs.rmSync(pasta, { recursive: true, force: true });' 's#'\''balcao-neutro-'\'')), fim = () => fs\.rmSync(pasta, { recursive: true, force: true });#'\''balcao-neutro-'\'')), fim = () => {};#'
sabota "v10 CP5 execução alheia não torna o status ambíguo" 'for (const r of perto) if (!await doAlvo(r)) return' 's#for (const r of perto) if (!await doAlvo(r)) return#for (const r of perto) if (false) return#'
sabota "v10 CP5 execução em andamento não conta" '!(r.status === '\''completed'\'' && Date.parse(r.updated_at) < hora)' 's#!(r\.status === '\''completed'\'' && Date\.parse(r\.updated_at) < hora)#Date.parse(r.updated_at) >= hora#'
sabota "v10 CP5 execução repetida conta só da última vez" 'Date.parse(r.created_at) <= hora && ' 's#Date\.parse(r\.created_at) <= hora && #Date.parse(r.run_started_at) <= hora \&\& #'
sabota "v10 CP5 execução já terminada conta" ' && !(r.status === '\''completed'\'' && Date.parse(r.updated_at) < hora)' 's# && !(r\.status === '\''completed'\'' && Date\.parse(r\.updated_at) < hora)##'
sabota "v10 CP5 PR alheio com outra base vale" 'prs.every(x => x.base && x.base.ref === alvo)' 's#prs\.every(x => x\.base && x\.base\.ref === alvo)#true#'
sabota "v10 CP5 PR alheio que muda o workflow vale" '(r.event === '\''pull_request_target'\'' || await naoMexeu(r.head_sha, p, blob))' 's#(r\.event === '\''pull_request_target'\'' || await naoMexeu(r\.head_sha, p, blob))#true#'
sabota "v10 CP5 PR alheio aberto antes do workflow é recusado" 'return !!ponto && dele === no(ponto, p);' 's#return !!ponto && dele === no(ponto, p);#return false;#'
sabota "v10 CP5 N1 PR alheio que andou é recusado" 'p.head.ref === r.head_branch' 's#p\.head\.ref === r\.head_branch#p.head.sha === r.head_sha#'
sabota "v10 CP5 N1 PR de outro ramo com o commit vale" ' && p.head.ref === r.head_branch' 's# && p\.head\.ref === r\.head_branch##'
sabota "v10 CP5 N1 execução sem PR vale" 'return prs.length > 0 && ' 's#return prs\.length > 0 && #return #'
sabota "v10 CP5 N1 workflow desfeito num PR que já entrou vale" 'return !!ponto && dele === no(ponto, p);' 's#return !!ponto && dele === no(ponto, p);#return true;#'
sabota "v10 CP5 N1 volta à versão velha do workflow vale" 'if (!saiu || dele !== await arquivoEm(saiu, p)) return false;' 's#if (!saiu || dele !== await arquivoEm(saiu, p)) return false;#if (!saiu) return false;#'
sabota "v10 CP3 N1 ramo reaproveitado é recusado" '.find(x => linha.has(x));' 's#\.find(x => linha\.has(x));#.slice(0, 1).find(x => linha.has(x));#'
sabota "v10 CP5 evento do ramo com outra versão vale" 'return await arquivoEm(r.head_sha, p) === blob;' 's#return await arquivoEm(r\.head_sha, p) === blob;#return true;#'
sabota "v10 CP5 versão antiga do workflow vale" '* 1000 <= Date.parse(r.created_at)))' 's#\* 1000 <= Date\.parse(r\.created_at)))#* 1000 <= Infinity))#'
sabota "v10 CP5 execução que falhou explica o status" 'perto.some(r => r.conclusion === '\''success'\'' && ' 's#perto\.some(r => r\.conclusion === '\''success'\'' && #perto.some(r => #'
sabota "v10 CP6 falha na corrente derruba o enviar" '} catch (e) { texto += '\''\nAVISO: não consegui conferir' 's#} catch (e) { texto += '\''\\nAVISO: não consegui conferir#} catch (e) { throw e; texto += '\''\\nAVISO: não consegui conferir#'
sabota "v10 CP6 sem GitHub para a prova, insiste na corrente" 'if (/^PROVA NÃO/.test(texto)) return texto;' 's#if (/\^PROVA NÃO/\.test(texto)) return texto;##'
sabota "v10 CP6 leitura repetida na mesma chamada" 'v === undefined ? (v = await ler()) : v' 's#v === undefined ? (v = await ler()) : v#await ler()#'
sabota "v10 CP6 alvo sem proteção lê a revisão" 'if (!temProtecao(regras)) return '\''sem prova'\'';' 's#if (!temProtecao(regras)) return '\''sem prova'\'';##'
sabota "v10 CP6 desde errado vira outro motivo" 'return e.detalhe || '\''os dois' 's#return e\.detalhe || '\''os dois#return '\''os dois#'
sabota "v10 CP6 a corrente escreve no GitHub" '  const lido = gh && {' 's#  const lido = gh && {#  if (gh) await chamarGitHub(gh, '\''POST'\'', caminhoRepo(gh) + '\''/issues/1/comments'\'', { body: '\''x'\'' }); const lido = gh \&\& {#'
# Git temporário do teste fresco (Auditor, 24/12 13:19): FG = provaFrescoGit; FG J = provaFrescoGitJuncao.
sabota "v10 FG J .git com a árvore do HEAD no lugar da junção" 'head + '\''^{tree}'\''' 's#head + '\''\^{tree}'\''#'\''HEAD^{tree}'\''#'
sabota "v10 FG J .git com a árvore do HEAD e sem conferência" 'head + '\''^{tree}'\''' 's#head + '\''\^{tree}'\''#'\''HEAD^{tree}'\''#;s#if (sujo) falha(#if (false) falha(#'
sabota "v10 FG J teste fresco inteiro do HEAD" 'async function fresco(head) {' 's#async function fresco(head) {#async function fresco(head) { head = '\''HEAD'\'';#'
sabota "v10 FG J commit de outra árvore" ''\''-m'\'', '\''fresco'\'', arvore]' 's#'\''-m'\'', '\''fresco'\'', arvore\]#'\''-m'\'', '\''fresco'\'', String(real(['\''rev-parse'\'', '\''HEAD^{tree}'\''])).trim()]#'
sabota "v10 FG sem .git temporário" 'const conferirGit = gitTemporario(head, pasta);' 's#const conferirGit = gitTemporario(head, pasta);#const conferirGit = () => {};#'
sabota "v10 FG divergência não recusa" 'if (sujo) falha(' 's#if (sujo) falha(#if (false) falha(#'
sabota "v10 FG falha do git não recusa" 'if (r.error || r.status !== 0) falha('\''git '\''' 's#if (r\.error || r\.status !== 0) falha('\''git '\''#if (false) falha('\''git '\''#'
sabota "v10 FG árvore com .git dentro passa pelo index-pack" 'arvore], '\''--strict'\'')' 's#arvore\], '\''--strict'\'')#arvore])#'
sabota "v10 FG git status a mais por arquivo de teste" 'doContexto('\''fresca'\'', false) || ' 's#doContexto('\''fresca'\'', false) || ##'
sabota "v10 FG refs/replace do repositório real vale" '{ ...process.env, GIT_NO_REPLACE_OBJECTS: '\''1'\'' }' 's#{ \.\.\.process\.env, GIT_NO_REPLACE_OBJECTS: '\''1'\'' }#{ ...process.env }#'
sabota "v10 FG config da máquina no .git" '...SEM_SISTEMA, GIT_CONFIG_GLOBAL: '\''/dev/null'\'',' 's#\.\.\.SEM_SISTEMA, GIT_CONFIG_GLOBAL: '\''/dev/null'\'',#...SEM_SISTEMA, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,#'
sabota "v10 FG pasta fica no disco" '    fs.rmSync(pasta, { recursive: true, force: true });' 's#    fs\.rmSync(pasta, { recursive: true, force: true });##'
sabota "v10 FG config de sistema vista pelo teste" 'comoBalcao(comandoTeste(t), SEM_SISTEMA)' 's#comoBalcao(comandoTeste(t), SEM_SISTEMA)#comoBalcao(comandoTeste(t))#'
sabota "v10 FG molde da máquina (ganchos)" ''\''--template='\'', ' 's#'\''--template='\'', ##'
sabota "v10 FG data variável" 'GIT_AUTHOR_DATE: '\''2000-01-01T00:00:00Z'\'',' 's#GIT_AUTHOR_DATE: '\''2000-01-01T00:00:00Z'\'',##'
sabota "v10 FG conversão de texto suja o estado" ''\''* -text -ident -filter -working-tree-encoding\n'\''' 's#'\''\* -text -ident -filter -working-tree-encoding\\n'\''#'\'''\''#'
sabota "v10 FG submódulo sem pasta" 'if (l.startsWith('\''160000 '\''))' 's#if (l\.startsWith('\''160000 '\''))#if (false)#'
sabota "v10 FG quem roda o teste grava no .git" '    conferirGit();' 's#    conferirGit();#    conferirGit(); spawnSync('\''chmod'\'', ['\''-R'\'', '\''a+rwX'\'', path.join(pasta, '\''.git'\'')]);#'
sabota "v10 FG ignorado a mais não recusa" 'novo(['\''status'\'', '\''--porcelain'\'', '\''--ignored'\'', ' 's#novo(\['\''status'\'', '\''--porcelain'\'', '\''--ignored'\'', #novo(['\''status'\'', '\''--porcelain'\'', #'
sabota "v10 FG codificação do atributo vale" ' -working-tree-encoding' 's# -working-tree-encoding##'
sabota "v10 FG safe.directory para qualquer pasta" 'GIT_CONFIG_VALUE_0: raiz(), ...mais' 's#GIT_CONFIG_VALUE_0: raiz(), \.\.\.mais#GIT_CONFIG_VALUE_0: '\''*'\'', ...mais#'
# P1b: `desde` pode ser uma lista de pontos revisados.
sabota_entr "v10 P1b a base usa o ponto mais antigo da lista" "'--topo-order', '-n', '1', ...noRamo).trim()" "s#'--topo-order', '-n', '1', ...noRamo).trim()#'--topo-order', '--no-walk', '--reverse', ...noRamo).trim().split('\\\\n')[0]#"
sabota_entr "v10 P1b ponto fora do ramo derruba a lista" "pontos.filter(d => ancestral(deps, d, head))" "s#pontos.filter(d => ancestral(deps, d, head))#(pontos.every(d => ancestral(deps, d, head)) ? pontos : [])#"
sabota "v10 P1b a corrente só aceita o primeiro ponto da lista" "if (pontos.includes(sha) " "s#if (pontos.includes(sha) #if (pontos[pontos.length - 1] === sha #"
sabota_valid "v10 D7 desde sem formato" "const ehSha = x => typeof x" "s#const ehSha = x => .*#const ehSha = x => x !== null#"
sabota_valid "v10 P1b lista de desde com repetição aceita" " && new Set(c.desde).size === c.desde.length" "s# \&\& new Set(c.desde).size === c.desde.length##"
sabota_valid "v10 P1b lista de desde sem teto" "c.desde.length <= 10" "s#c.desde.length <= 10#true#"
sabota_valid "v10 P1b lista de desde vazia aceita" "c.desde.length >= 1" "s#c.desde.length >= 1#true#"
sabota_valid "v10 P1b item da lista sem formato aceito" "c.desde.every(ehSha)" "s#c.desde.every(ehSha)#true#"
# D8: livres no envio.
sabota "v10 D8 enviar não commita as livres" "const avisoLivres = trabalho ? livresNoEnvio() : '';" "s#trabalho ? livresNoEnvio() : ''#''#"
sabota_entr "v10 D4 curinga do Edit não lido" "m[1].split('*').map(" "s#m\[1\]\.split('\*')\.map(#[m[1]].map(#"
sabota_entr "v10 D4 curinga do Edit atravessa pasta" "join('[^/]*') + '(/|" "s#join('\[^/\]\*')#join('.*')#"
sabota "v10 D clone raso sem buscar a história" "...(raso ? ['--unshallow'] : [])," "s#\.\.\.(raso ? \['--unshallow'\] : \[\]),##"
sabota "v10 I1b busca cortada com SIGKILL deixa a trava do git" "killSignal: 'SIGTERM', matarApos: 5000" "s#killSignal: 'SIGTERM', matarApos: 5000#killSignal: 'SIGKILL', matarApos: 5000#"
sabota "v10 I1b git que ignora o SIGTERM prende o balcão" ", matarApos: 5000" "s#, matarApos: 5000##"
sabota "v10 I1b história com o teto curto da ponta" "raso ? TEMPO_HISTORIA_MS : TEMPO_BUSCA_MS" "s#raso ? TEMPO_HISTORIA_MS : TEMPO_BUSCA_MS#TEMPO_BUSCA_MS#"
sabota "v10 M3b GitHub fora do ar no publicar pede nova fala" '+ '\'')'\'') + '\''. Nada rodou.'\'' + TENTAR_DE_NOVO' 's#+ '\'')'\'') + '\''\. Nada rodou\.'\'' + TENTAR_DE_NOVO#+ '\'')'\'') + '\''.'\'' + naoRodou#'
sabota "v10 M3b publicar sem alcançar o origin não manda tentar de novo" "Nada rodou.' + TENTAR_DE_NOVO);" "s#nNada rodou.' + TENTAR_DE_NOVO#nNada rodou.' + PROX_AVISAR#"
# v10 D fim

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
