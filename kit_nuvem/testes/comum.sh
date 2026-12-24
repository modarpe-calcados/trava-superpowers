#!/bin/bash
# Auxiliar dos testes do kit_nuvem (t1_bloqueio.sh, t2_fixacao.sh). Carregado com `source`; não roda sozinho.
# Toda execução do bootstrap usa raiz falsa (TRAVA_RAIZ_TESTE=<pasta tmp>): nada é gravado em /etc, /var/lib, /home de verdade.
# Os caminhos são relativos a ESTE arquivo, para que kit_nuvem/sabotar/*.sh rode os testes numa cópia sabotada do kit.

KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BOOT_ORIG="$KIT/bootstrap_ambiente.sh"
BLOQUEIO_REF="$KIT/managed/bloqueio.json"
GIT_REAL="$(command -v git)"
CURL_REAL="$(command -v curl)"
_ok=0; _falhas=0
_tmps=()
unset PONTE_NAVEGADOR_URL # a do ambiente é a de verdade: cada teste põe a sua
export TRAVA_TESTE=1  # a raiz falsa (TRAVA_RAIZ_TESTE, sob /tmp/) só vale com isto: kit_nuvem/raiz_teste.sh
trap 'rm -rf "${_tmps[@]}"' EXIT

ok()    { echo "ok: $1"; _ok=$((_ok+1)); }
falha() { echo "FALHOU: $1 — $2"; _falhas=$((_falhas+1)); }
fim()   { echo "$_ok ok, $_falhas falhas ($(basename "$0"))"; [ "$_falhas" -eq 0 ]; }

# nova_raiz: cria uma raiz falsa vazia e imprime o caminho (sempre dentro de mktemp -d).
# Os testes a chamam como r="$(nova_raiz)": dentro do $( ) um _tmps+= se perderia (TAG_TMPLIMPO). Por isso as raízes
# nascem dentro de _base, criada e registrada aqui no shell do teste; o trap EXIT leva junto os $r.saida/$r.rc vizinhos.
_base="$(mktemp -d)" || exit 2; _tmps+=("$_base")
nova_raiz() { mktemp -d "$_base/raiz.XXXXXX"; }

# boot_copia <raiz> <KIT_SHA256> [<KIT_COMMIT>]: cópia do bootstrap com só as linhas fixadas trocadas; imprime o caminho.
boot_copia() {
  local b="$1/bootstrap.sh"
  sed -e "s/^KIT_SHA256=.*/KIT_SHA256=$2/" -e "${3+s/^KIT_COMMIT=.*/KIT_COMMIT=$3/}" "$BOOT_ORIG" > "$b"
  echo "$b"
}

# publica <repositório git> <base>: imita o codeload do GitHub para o modo "publico". Grava em
# <base>/<REPO_PUB>/tar.gz/<HEAD> o tar.gz do HEAD inteiro com a pasta-prefixo <nome>-<HEAD>/, como o codeload devolve.
# Imprime o HEAD. O bootstrap usa <base> com KIT_BASE_TESTE=file://<base> (só vale com TRAVA_TESTE=1).
REPO_PUB=modarpe-calcados/trava-superpowers
publica() {
  local sha d; sha="$(git -C "$1" rev-parse HEAD)" || return 1; d="$2/$REPO_PUB/tar.gz"; mkdir -p "$d"
  git -C "$1" archive --format=tar.gz --prefix="trava-superpowers-$sha/" HEAD > "$d/$sha" && echo "$sha"
}

# impressao <dir>: KIT_SHA256 da árvore kit_nuvem/ + tools/ em <dir>, calculada à parte (node, sem o código do
# bootstrap). Linhas "<modo> <sha256> <caminho>" em ordem de bytes do caminho; modo 100755 se o dono executa,
# senão 100644; symlink = 120000 e sha256 do alvo. Imprime o sha256 da lista.
impressao() {
  node - "$1" <<'JS'
const fs = require("fs"), path = require("path"), cr = require("crypto");
const h = (b) => cr.createHash("sha256").update(b).digest("hex"), raiz = process.argv[2], itens = [];
const anda = (rel) => { const st = fs.lstatSync(path.join(raiz, rel));
  if (st.isDirectory()) { for (const n of fs.readdirSync(path.join(raiz, rel))) anda(rel + "/" + n); }
  else if (st.isSymbolicLink()) itens.push([rel, "120000 " + h(fs.readlinkSync(path.join(raiz, rel), { encoding: "buffer" }))]);
  else if (st.isFile()) itens.push([rel, ((st.mode & 0o100) ? "100755 " : "100644 ") + h(fs.readFileSync(path.join(raiz, rel)))]);
  else throw new Error("tipo não suportado: " + rel); };
anda("kit_nuvem"); anda("tools");
itens.sort((a, b) => Buffer.compare(Buffer.from(a[0]), Buffer.from(b[0])));
console.log(h(itens.map(([p, l]) => l + " " + p + "\n").join("")));
JS
}

# roda_boot <raiz> <bootstrap> [VAR=valor ...]: roda o bootstrap na raiz falsa; RC recebe o código de saída.
# Recusa raiz vazia ou fora de mktemp (proteção contra gravar no sistema de verdade).
# KIT_SHA sai do ambiente como na nuvem (lá ele não existe); só entra se o teste o passar em VAR=valor.
roda_boot() {
  local raiz="$1" boot="$2"; shift 2
  case "$raiz" in /tmp/*/*|/tmp/tmp.*) ;; *) echo "RAIZ_PERIGOSA: '$raiz'"; exit 2 ;; esac
  [ -d "$raiz" ] || { echo "RAIZ_PERIGOSA: '$raiz' não existe"; exit 2; }
  RC=0
  env -u KIT_CLONE -u KIT_FORNECEDOR -u KIT_URL -u KIT_SHA -u KIT_BASE_TESTE TRAVA_RAIZ_TESTE="$raiz" "$@" bash "$boot" >"$raiz/saida" 2>&1 || RC=$?
}

# espioes <raiz>: põe curl e git falsos no começo do PATH; cada chamada anota em <raiz>/rede.log se,
# naquele instante, o managed-settings já era o bloqueio byte a byte, seguido dos argumentos. Imprime o PATH a usar.
espioes() {
  local raiz="$1" n
  mkdir -p "$raiz/espioes"
  for n in curl git; do
    local real; [ "$n" = curl ] && real="$CURL_REAL" || real="$GIT_REAL"
    cat > "$raiz/espioes/$n" <<EOF
#!/bin/bash
if cmp -s "\$TRAVA_RAIZ_TESTE/etc/claude-code/managed-settings.json" "$BLOQUEIO_REF"; then echo "$n bloqueio"; else echo "$n SEM_BLOQUEIO"; fi | tr -d '\\n' >> "$raiz/rede.log"; echo " \$*" >> "$raiz/rede.log"
exec "$real" "\$@"
EOF
    chmod +x "$raiz/espioes/$n"
  done
  echo "$raiz/espioes:$PATH"
}

ms()   { echo "$1/etc/claude-code/managed-settings.json"; }
erro() { cat "$1/var/lib/balcao/instalacao.erro" 2>/dev/null; }
