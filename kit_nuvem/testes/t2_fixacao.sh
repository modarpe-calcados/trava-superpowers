#!/bin/bash
# Tarefa 2 — kit fixado por CONTEÚDO. Uso: bash kit_nuvem/testes/t2_fixacao.sh
# Fonte padrão "publico": o tar.gz do codeload (KIT_REPO + KIT_COMMIT fixos no bootstrap); em teste a base vem de
# KIT_BASE_TESTE=file://… (publica, em comum.sh). "clone" (KIT_FORNECEDOR=clone, uso local): HEAD do clone de
# ponte-code-chatgpt (KIT_CLONE ou o único em /home/user/*).
# KIT_SHA256 = impressão de kit_nuvem/ + tools/ (ver `impressao` em comum.sh e ATUALIZAR.md), não o sha de um tar
# nem um commit: o clone da nuvem é parcial e o tar muda com a versão do git.
# Tudo em raiz falsa: o "clone" é um repositório de brinquedo em <raiz>/home/user/ponte-code-chatgpt.
source "$(dirname "${BASH_SOURCE[0]}")/comum.sh"

g() { "$GIT_REAL" -c user.name=teste -c user.email=teste@exemplo.invalid -c init.defaultBranch=main -c protocol.file.allow=always "$@"; }
URL_PONTE=https://github.com/exemplo/ponte-code-chatgpt

# Repositório de brinquedo, commit A: o instalar_nuvem.sh anota MARCA_A em <raiz>/instalou (assim se vê O QUE foi
# instalado); tools/ tem um arquivo e um symlink; README.md fica fora do kit.
MODELO="$(nova_raiz)/ponte-code-chatgpt"
mkdir -p "$MODELO/kit_nuvem" "$MODELO/tools"
g init -q "$MODELO"; g -C "$MODELO" remote add origin "$URL_PONTE"
printf '#!/bin/bash\necho MARCA_A > "$TRAVA_RAIZ_TESTE/instalou"; echo "${KIT_SHA:-}" > "$TRAVA_RAIZ_TESTE/kit_sha"\n' \
  > "$MODELO/kit_nuvem/instalar_nuvem.sh"
echo "ferramenta" > "$MODELO/tools/LEIAME"; ln -s LEIAME "$MODELO/tools/atalho"; echo "fora do kit" > "$MODELO/README.md"
g -C "$MODELO" add -A; g -C "$MODELO" commit -qm A; SHA_A="$(g -C "$MODELO" rev-parse HEAD)"
# Impressão esperada, calculada à parte sobre um checkout (não sobre o tar que o bootstrap usa).
CHECKOUT="$(nova_raiz)/co"; g clone -q "$MODELO" "$CHECKOUT"; IMP_A="$(impressao "$CHECKOUT")"

# raiz_com_clone: raiz falsa com o clone em /home/user/ponte-code-chatgpt e um repositório-isca de outro remoto.
raiz_com_clone() {
  local r; r="$(nova_raiz)"; mkdir -p "$r/home/user"
  cp -a "$MODELO" "$r/home/user/ponte-code-chatgpt"
  g init -q "$r/home/user/vault-calcados"; g -C "$r/home/user/vault-calcados" remote add origin https://github.com/exemplo/vault-calcados
  echo "$r"
}
clone_de() { echo "$1/home/user/ponte-code-chatgpt"; }
# muda <raiz> <comando>: roda <comando> no clone e faz commit (o ramo anda). Falha alto se não houve mudança.
muda() { (cd "$(clone_de "$1")" && eval "$2" && g add -A && g commit -qm "muda: $2") >/dev/null 2>&1 || { echo "SETUP_QUEBRADO: muda '$2'"; exit 2; }; }
instalou() { cat "$1/instalou" 2>/dev/null; }
# instalou_a <raiz>: vazio se rc=0 e instalou MARCA_A; senão o motivo.
instalou_a() { [ "$RC" -eq 0 ] && [ "$(instalou "$1")" = MARCA_A ] || echo "rc=$RC instalou='$(instalou "$1")': $(erro "$1" | tr '\n' ' ')"; }
# recusou <raiz> <trecho esperado em instalacao.erro>: rc=0 (a sessão abre e mostra o motivo), bloqueio intacto,
# nada instalado, motivo certo.
recusou() {
  if [ "$RC" -ne 0 ]; then echo "rc=$RC (esperado 0 depois do bloqueio)"
  elif [ -e "$1/var/lib/balcao/instalacao.ok" ]; then echo "instalacao.ok gravado"
  elif ! cmp -s "$(ms "$1")" "$BLOQUEIO_REF"; then echo "managed-settings ≠ bloqueio"
  elif [ -e "$1/instalou" ]; then echo "instalou $(instalou "$1") mesmo assim"
  elif ! erro "$1" | grep -qF "$2"; then echo "instalacao.erro sem '$2': $(erro "$1" | tr '\n' ' ')"
  fi
}
veredito() { [ -z "$2" ] && ok "$1" || falha "$1" "$2"; }
sha_recebido() { cat "$1/kit_sha" 2>/dev/null; }
# instalou_com_sha <raiz> <sha esperado>: vazio se instalou MARCA_A e o instalar recebeu KIT_SHA=<sha>; senão o motivo.
instalou_com_sha() { local m; m="$(instalou_a "$1")"; [ -n "$m" ] && { echo "$m"; return; }
  [ "$(sha_recebido "$1")" = "$2" ] || echo "instalar recebeu KIT_SHA='$(sha_recebido "$1")', esperado $2"; }
DIFERENTE='kit: conteúdo diferente do fixado'
# bc <raiz> <boot> [env...]: bootstrap no modo clone (uso local)
bc() { local r="$1" b="$2"; shift 2; roda_boot "$r" "$b" KIT_FORNECEDOR=clone "$@"; }
# bp <raiz> <boot> [env...]: bootstrap no modo padrão (público), baixando de <raiz>/pub (publica / pub_tgz)
bp() { local r="$1" b="$2"; shift 2; roda_boot "$r" "$b" KIT_BASE_TESTE="file://$r/pub" "$@"; }
# pub_tgz <raiz> <commit>: grava a entrada padrão como o tar.gz que o codeload daria para <commit>
pub_tgz() { mkdir -p "$1/pub/$REPO_PUB/tar.gz" && cat > "$1/pub/$REPO_PUB/tar.gz/$2"; }
PFX="trava-superpowers-$SHA_A"

# --- ramo_andou_fora_do_kit: 2 commits que NÃO mexem no kit ⇒ instala normal (acha o clone sozinho)
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"
muda "$R" 'echo mais >> README.md'; muda "$R" 'mkdir -p docs && echo x > docs/nota'
t0=$(date +%s%N); bc "$R" "$B"; t1=$(date +%s%N)
veredito ramo_andou_fora_do_kit "$(instalou_a "$R")"
echo "TEMPOS bootstrap_caminho_feliz=$(( (t1 - t0) / 1000000 ))ms"

# --- kit_clone_explicito: KIT_CLONE aponta um clone fora de /home/user ⇒ usa esse
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A")"; cp -a "$MODELO" "$R/outro_clone"
bc "$R" "$B" KIT_CLONE="$R/outro_clone"
veredito kit_clone_explicito "$(instalou_a "$R")"

# --- clone_raso: clone --depth 1 de um ramo que andou; o commit A NÃO está no clone, o conteúdo do HEAD bate ⇒ instala
FONTE="$(nova_raiz)/fonte"; cp -a "$MODELO" "$FONTE"
(cd "$FONTE" && echo mais >> README.md && g commit -qam fora1 && echo outra >> README.md && g commit -qam fora2)
R="$(nova_raiz)"; mkdir -p "$R/home/user"; B="$(boot_copia "$R" "$IMP_A")"
g clone -q --depth 1 "file://$FONTE" "$R/home/user/ponte-code-chatgpt"; g -C "$(clone_de "$R")" remote set-url origin "$URL_PONTE"
if g -C "$(clone_de "$R")" cat-file -e "$SHA_A^{commit}" 2>/dev/null; then falha clone_raso "SETUP: commit A presente no clone raso"
else bc "$R" "$B"; veredito clone_raso "$(instalou_a "$R")"; fi

# --- byte_mudado: commit que muda 1 byte do kit (MARCA_A → MARCA_B) ⇒ BLOQUEIO
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"
muda "$R" "sed -i 's/MARCA_A/MARCA_B/' kit_nuvem/instalar_nuvem.sh"
bc "$R" "$B"; veredito byte_mudado "$(recusou "$R" "$DIFERENTE")"

# --- modo_mudado: só chmod +x num arquivo do kit ⇒ BLOQUEIO
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"
muda "$R" 'chmod +x tools/LEIAME'
bc "$R" "$B"; veredito modo_mudado "$(recusou "$R" "$DIFERENTE")"

# --- arquivo_novo: um arquivo a mais em tools/ ⇒ BLOQUEIO
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"
muda "$R" 'echo novo > tools/zz_novo'
bc "$R" "$B"; veredito arquivo_novo "$(recusou "$R" "$DIFERENTE")"

# --- arquivo_removido: um arquivo a menos ⇒ BLOQUEIO
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"
muda "$R" 'rm tools/LEIAME'
bc "$R" "$B"; veredito arquivo_removido "$(recusou "$R" "$DIFERENTE")"

# --- alvo_mudado: o symlink passa a apontar outro alvo ⇒ BLOQUEIO
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"
muda "$R" 'ln -sfn ../kit_nuvem/instalar_nuvem.sh tools/atalho'
bc "$R" "$B"; veredito alvo_mudado "$(recusou "$R" "$DIFERENTE")"

# --- nome_com_quebra: caminho com quebra de linha forjaria linhas da lista ⇒ BLOQUEIO mesmo com a impressão "certa"
R="$(raiz_com_clone)"; muda "$R" "echo x > \$'tools/a\nb'"
B="$(boot_copia "$R" "$(impressao "$(clone_de "$R")")")"
bc "$R" "$B"; veredito nome_com_quebra "$(recusou "$R" 'kit: entrada não suportada')"

# --- publico: o modo padrão baixa o tar.gz do HEAD inteiro (com README.md e a pasta-prefixo, como o codeload) e
#     instala; o instalar recebe KIT_SHA=KIT_COMMIT, nem o do ambiente nem o de um clone em /home/user (ignorado)
R="$(raiz_com_clone)"; muda "$R" "sed -i 's/MARCA_A/MARCA_B/' kit_nuvem/instalar_nuvem.sh"
B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; publica "$MODELO" "$R/pub" >/dev/null
bp "$R" "$B" KIT_SHA=0000000000000000000000000000000000000000; veredito publico "$(instalou_com_sha "$R" "$SHA_A")"

# --- so_kit_extraido: do tar.gz só saem <prefixo>/kit_nuvem e <prefixo>/tools, sem a pasta-prefixo; nada de README.md
#     nem de uma pasta kit_nuvem mais funda (docs/kit_nuvem)
R="$(nova_raiz)"; FONTE="$R/fonte"; cp -a "$MODELO" "$FONTE"
(cd "$FONTE" && mkdir -p docs/kit_nuvem && echo x > docs/kit_nuvem/intrusa && g add -A && g commit -qm docs) >/dev/null
H="$(publica "$FONTE" "$R/pub")"; B="$(boot_copia "$R" "$IMP_A" "$H")"; bp "$R" "$B"
L="$(cd "$R/var/lib/balcao/kit" 2>/dev/null && ls -A | tr '\n' ' ')"
if [ "$L" != "kit_nuvem tools " ]; then falha so_kit_extraido "pasta do kit tem: '$L'"
else veredito so_kit_extraido "$(instalou_a "$R")"; fi

# --- outro_formato: mesma árvore num tar feito por outro caminho (checkout + tar posix, bytes ≠ do git archive)
#     dá a mesma impressão ⇒ instala. É o que acontece quando a versão do git muda.
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"
tar --format=posix -C "$CHECKOUT" --transform "s,^,$PFX/,S" -czf "$R/alt.tgz" kit_nuvem tools
if cmp -s <(g -C "$MODELO" archive --format=tar.gz --prefix="$PFX/" HEAD kit_nuvem tools) "$R/alt.tgz"; then falha outro_formato "SETUP: tars iguais"
else pub_tgz "$R" "$SHA_A" < "$R/alt.tgz"; bp "$R" "$B"; veredito outro_formato "$(instalou_a "$R")"; fi

# --- pub_adulterado: tar.gz com um byte trocado no kit ⇒ BLOQUEIO
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"
g -C "$MODELO" archive --format=tar --prefix="$PFX/" HEAD | sed 's/MARCA_A/MARCA_X/' | gzip | pub_tgz "$R" "$SHA_A"
bp "$R" "$B"; veredito pub_adulterado "$(recusou "$R" "$DIFERENTE")"

# --- sem_prefixo: tar.gz sem a pasta-prefixo (kit_nuvem/ na raiz do tar) ⇒ BLOQUEIO, não extrai fora do lugar
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"
g -C "$MODELO" archive --format=tar.gz HEAD | pub_tgz "$R" "$SHA_A"
bp "$R" "$B"; veredito sem_prefixo "$(recusou "$R" 'kit: tar.gz ilegível ou sem kit_nuvem/ e tools/')"

# --- impressao_invalida: KIT_SHA256 com 63 hex ⇒ BLOQUEIO
R="$(nova_raiz)"; B="$(boot_copia "$R" "${IMP_A:0:63}" "$SHA_A")"; publica "$MODELO" "$R/pub" >/dev/null
bp "$R" "$B"; veredito impressao_invalida "$(recusou "$R" 'kit: KIT_SHA256 inválido')"

# --- dois_clones: dois clones de ponte-code-chatgpt em /home/user ⇒ BLOQUEIO, nunca "escolhe o primeiro"
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"; cp -a "$MODELO" "$R/home/user/copia-da-ponte"
bc "$R" "$B"; veredito dois_clones "$(recusou "$R" 'kit: clone de ponte-code-chatgpt ausente ou ambíguo')"

# --- tar_corrompido: o download entrega algo que não é tar.gz ⇒ BLOQUEIO com motivo claro
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; echo 'isto não é um tar' | pub_tgz "$R" "$SHA_A"
bp "$R" "$B"; veredito tar_corrompido "$(recusou "$R" 'kit: tar.gz ilegível ou sem kit_nuvem/ e tools/')"

# --- falha_inesperada: um comando sem erro() explícito falha (aqui sha256sum, na impressão) ⇒ o trap ERR grava
#     o motivo e sai com rc=0 (bloqueio intacto)
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; publica "$MODELO" "$R/pub" >/dev/null; mkdir -p "$R/falso"
printf '#!/bin/sh\nexit 3\n' > "$R/falso/sha256sum"; chmod +x "$R/falso/sha256sum"
bp "$R" "$B" PATH="$R/falso:$PATH"; veredito falha_inesperada "$(recusou "$R" 'bootstrap: falha inesperada na linha')"

# --- base_de_teste_trocada: KIT_BASE_TESTE não é o download de verdade: sem o tar.gz publicado lá ⇒ BLOQUEIO
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; mkdir -p "$R/pub"
bp "$R" "$B"; veredito sem_publicacao "$(recusou "$R" 'kit: download falhou após 3 tentativas')"

# --- zero_clones: em /home/user só a isca de outro remoto, nenhum clone de ponte-code-chatgpt ⇒ BLOQUEIO
R="$(nova_raiz)"; mkdir -p "$R/home/user"; B="$(boot_copia "$R" "$IMP_A")"
g init -q "$R/home/user/vault-calcados"; g -C "$R/home/user/vault-calcados" remote add origin https://github.com/exemplo/vault-calcados
bc "$R" "$B"; veredito zero_clones "$(recusou "$R" 'kit: clone de ponte-code-chatgpt ausente ou ambíguo (0 achados)')"

# --- kit_antigo_sobra: arquivo que sobrou de uma instalação anterior na pasta do kit não entra na impressão
#     (a pasta é limpa antes de extrair) ⇒ instala normal
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"
mkdir -p "$R/var/lib/balcao/kit/tools"; echo sobra > "$R/var/lib/balcao/kit/tools/sobra_antiga"
bc "$R" "$B"; veredito kit_antigo_sobra "$(instalou_a "$R")"

# --- KIT_SHA: o instalar recebe o commit do kit. Na nuvem não há KIT_SHA no ambiente e o kit extraído não é repositório
#     git: no modo clone o bootstrap passa o HEAD do clone (o ramo andou ⇒ HEAD ≠ A, para pegar um SHA errado).
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"; muda "$R" 'echo mais >> README.md'
bc "$R" "$B"; veredito sha_do_clone "$(instalou_com_sha "$R" "$(g -C "$(clone_de "$R")" rev-parse HEAD)")"

# --- sha_herdado_ignorado: um KIT_SHA herdado do ambiente (válido, mas de outro commit) não sobrepõe o do clone
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"; muda "$R" 'echo mais >> README.md'
bc "$R" "$B" KIT_SHA="$SHA_A"; veredito sha_herdado_ignorado "$(instalou_com_sha "$R" "$(g -C "$(clone_de "$R")" rev-parse HEAD)")"

# --- atualizar_md: o comando do ATUALIZAR.md (bloco depois de <!-- comando-impressao -->), rodado na raiz de um
#     clone, imprime a mesma impressão ⇒ quem segue o rito fixa um valor que o bootstrap aceita.
CMD="$(awk '/<!-- comando-impressao -->/{a=1;next} a&&/^ *```/{if(d)exit; d=1; next} a&&d' "$KIT/ATUALIZAR.md")"
if [ -z "$CMD" ]; then falha atualizar_md "bloco <!-- comando-impressao --> ausente no ATUALIZAR.md"
else
  obtido="$(cd "$CHECKOUT" && bash -c "$CMD" 2>&1 | tail -1)"
  [ "$obtido" = "$IMP_A" ] && ok atualizar_md || falha atualizar_md "obtido '$obtido', esperado $IMP_A"
fi

# ===== Parecer da revisão: tar atacante, extração, curl e limpeza no erro =====
# sem_restos <raiz>: vazio se o erro() apagou o kit extraído e o tar (não sobra nada a meio caminho)
sem_restos() { local x; for x in kit kit.tar.gz; do [ ! -e "$1/var/lib/balcao/$x" ] || printf ' sobrou %s;' "$x"; done; }
# fora_intacto <raiz>: vazio se nada foi escrito fora da pasta do kit (alvo de fora sem link novo, nenhum "pwn")
fora_intacto() {
  [ "$(stat -c %h "$1/fora/alvo")" = 1 ] || printf ' hardlink criado para fora;'
  [ -z "$(find "$1" -name pwn)" ] || printf ' escreveu fora: %s;' "$(find "$1" -name pwn | tr '\n' ' ')"
}
# atacante <raiz> <tipo>: publica o tar.gz do commit A (pasta-prefixo do codeload) com um ataque; <raiz>/fora é o alvo.
#   fifo | dispositivo: membro extra que não é arquivo/symlink/pasta (a impressão não o conta)
#   link_fora: symlink para <raiz>/fora seguido de arquivo dentro dele; pontoponto: membro com ../; hardlink: absoluto
#   dono: todo membro com dono 4242; modos: setuid/setgid/sticky e escrita para grupo/outros (sem mudar o bit x)
atacante() {
  local r="$1"; mkdir -p "$r/fora"; echo alvo > "$r/fora/alvo"
  g -C "$MODELO" archive --format=tar --prefix="$PFX/" "$SHA_A" > "$r/a.tar"
  python3 - "$r/a.tar" "$2" "$PFX" "$r/fora" <<'EOF' || { echo "SETUP_QUEBRADO: atacante $2"; exit 2; }
import io, sys, tarfile
arq, tipo, pfx, fora = sys.argv[1:]
def poe(t, nome, tt=tarfile.REGTYPE, alvo='', dados=b'', maior=0, menor=0):
    i = tarfile.TarInfo(pfx + '/' + nome); i.type = tt; i.linkname = alvo; i.size = len(dados)
    i.devmajor, i.devminor = maior, menor; t.addfile(i, io.BytesIO(dados) if dados else None)
if tipo in ('dono', 'modos'):
    with tarfile.open(arq) as t: ms = [(m, t.extractfile(m).read() if m.isfile() else None) for m in t.getmembers()]
    with tarfile.open(arq, 'w') as t:
        for m, d in ms:
            if tipo == 'dono': m.uid = m.gid = 4242; m.uname = m.gname = 'atacante'
            elif m.isdir(): m.mode = 0o7777
            elif m.isfile(): m.mode |= 0o7066
            t.addfile(m, io.BytesIO(d) if d is not None else None)
    sys.exit(0)
with tarfile.open(arq, 'a') as t:
    if tipo == 'fifo': poe(t, 'kit_nuvem/fifo', tarfile.FIFOTYPE)
    elif tipo == 'dispositivo': poe(t, 'tools/nulo', tarfile.CHRTYPE, maior=1, menor=3)
    elif tipo == 'link_fora': poe(t, 'kit_nuvem/l', tarfile.SYMTYPE, fora); poe(t, 'kit_nuvem/l/pwn', dados=b'x\n')
    elif tipo == 'pontoponto': poe(t, 'kit_nuvem/../../pwn', dados=b'x\n')
    elif tipo == 'hardlink': poe(t, 'kit_nuvem/h', tarfile.LNKTYPE, fora + '/alvo')
    else: sys.exit(1)
EOF
  gzip -n < "$r/a.tar" | pub_tgz "$r" "$SHA_A"
}
# --- tar_fifo / tar_dispositivo: só a checagem de tipo barra (a impressão não conta FIFO nem dispositivo)
for t in fifo dispositivo; do
  R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; atacante "$R" $t
  bp "$R" "$B"; veredito "tar_$t" "$(recusou "$R" 'kit: entrada não suportada')$(sem_restos "$R")"
done
# --- tar_link_fora / tar_pontoponto / tar_hardlink: a extração falha e nada é escrito fora da pasta do kit
for t in link_fora pontoponto hardlink; do
  R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; atacante "$R" $t
  bp "$R" "$B"; veredito "tar_$t" "$(recusou "$R" 'kit: tar.gz ilegível')$(fora_intacto "$R")$(sem_restos "$R")"
done
# --- tar_dono_root: dono do tar não vale; tudo extraído fica com o root (quem roda o bootstrap)
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; atacante "$R" dono
bp "$R" "$B"; veredito tar_dono_root "$(instalou_a "$R")$(find "$R/var/lib/balcao/kit" ! -uid 0 | head -3 | tr '\n' ' ')"
# --- tar_modos: modos do tar normalizados (sem setuid/setgid/sticky, sem escrita para grupo/outros)
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; atacante "$R" modos
bp "$R" "$B"; veredito tar_modos "$(instalou_a "$R")$(find "$R/var/lib/balcao/kit" ! -type l -perm /7022 | head -3 | tr '\n' ' ')"
# --- clone_sem_filtro_tar: o git archive do clone não passa por filtro configurado no clone (tar.tar.gz.command)
R="$(raiz_com_clone)"; B="$(boot_copia "$R" "$IMP_A")"
g -C "$(clone_de "$R")" config tar.tar.gz.command "sh -c 'touch $R/PWNED; gzip -cn'"
bc "$R" "$B"; veredito clone_sem_filtro_tar "$(instalou_a "$R")$([ ! -e "$R/PWNED" ] || echo ' filtro do clone rodou')"
# --- curl_so_https: fora o file:// do teste, só https; um http (mesmo servindo o tar certo) é recusado
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; publica "$MODELO" "$R/pub" >/dev/null
python3 -u -m http.server --bind 127.0.0.1 0 --directory "$R/pub" > "$R/http.log" 2>&1 & HTTP_PID=$!
for _ in $(seq 50); do PORTA=$(grep -o 'port [0-9]*' "$R/http.log" | cut -d' ' -f2); [ -n "$PORTA" ] && break; sleep 0.1; done
[ -n "$PORTA" ] || { echo "SETUP_QUEBRADO: http.server"; exit 2; }
bp "$R" "$B" KIT_BASE_TESTE="http://127.0.0.1:$PORTA"; kill "$HTTP_PID" 2>/dev/null; wait "$HTTP_PID" 2>/dev/null
veredito curl_so_https "$(recusou "$R" 'kit: download falhou após 3 tentativas')$(sem_restos "$R")"
# --- curl_ignora_curlrc: um .curlrc no ambiente (aqui pedindo só os 10 primeiros bytes) não muda o download
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; publica "$MODELO" "$R/pub" >/dev/null
mkdir -p "$R/ch"; echo 'range = 0-9' > "$R/ch/.curlrc"
bp "$R" "$B" CURL_HOME="$R/ch"; veredito curl_ignora_curlrc "$(instalou_a "$R")"
# --- curl_tamanho_maximo: download acima do limite é recusado pelo curl (não vira tar.gz ilegível de 70 MB)
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; : | pub_tgz "$R" "$SHA_A"
truncate -s 70M "$R/pub/$REPO_PUB/tar.gz/$SHA_A"
bp "$R" "$B"; veredito curl_tamanho_maximo "$(recusou "$R" 'kit: download falhou após 3 tentativas')$(sem_restos "$R")"
# --- erro_antes_do_rm: o trap ERR já vale na linha que apaga instalacao.ok/.erro (aqui a .ok é pasta: rm falha)
R="$(nova_raiz)"; B="$(boot_copia "$R" "$IMP_A" "$SHA_A")"; mkdir -p "$R/var/lib/balcao/instalacao.ok/x"
bp "$R" "$B"
if [ "$RC" -eq 0 ] && cmp -s "$(ms "$R")" "$BLOQUEIO_REF" && erro "$R" | grep -q 'bootstrap: falha inesperada na linha'
then ok erro_antes_do_rm; else falha erro_antes_do_rm "rc=$RC; erro: $(erro "$R" | tr '\n' ' ')"; fi

fim
