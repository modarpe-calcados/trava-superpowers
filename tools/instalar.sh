#!/bin/bash
# Instala o balcão nesta máquina. Idempotente: pode rodar quantas vezes quiser.
# Uso:  sudo bash tools/instalar.sh <usuario-que-roda-o-agente>      (ex.: agent)
#
# - cria os usuários de sistema `balcao` e `juiz` (sem login), se não existirem;
# - cria /srv/balcao-ocultos/<repo> e /srv/balcao-pareceres/<repo> (root:root 0700),
#   sem apagar o que já estiver dentro;
# - deixa o projeto com dono root, sem escrita de grupo/outros e com o+rX
#   (`balcao` lê, não grava);
# - confere unshare, setpriv e runuser com um teste real da jaula
#   (falhou → "jaula indisponível" e exit 1, antes de mudar qualquer coisa);
# - AVISA (sem bloquear) se o usuário do agente tiver sudo;
# - imprime um relatório.
#
# BALCAO_PREFIXO=/algum/dir  → raiz falsa para os caminhos /srv (usado pelo teste).
# Os usuários são sempre os do sistema (não há prefixo para /etc/passwd).
set -u
umask 022

PREFIXO="${BALCAO_PREFIXO:-}"
AGENTE="${1:-}"
if [ -z "$AGENTE" ]; then
  echo "uso: sudo bash $0 <usuario-que-roda-o-agente>   (ex.: agent)" >&2
  exit 2
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "erro: rode como root (sudo bash $0 $AGENTE)" >&2
  exit 2
fi

AQUI="$(cd "$(dirname "$0")/.." && pwd -P)"
# safe.directory: o projeto pode ainda ser de outro dono (ex.: agent) — sem isso o git recusa.
gitp() { git -c safe.directory='*' -C "$AQUI" "$@"; }
PROJ="$(gitp rev-parse --show-toplevel 2>/dev/null || echo "$AQUI")"
COMUM="$(gitp rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
# Mesmo nome que o balcao.js usa (nomeRepo): pasta que contém o .git comum (vale em worktree).
if [ -n "$COMUM" ]; then REPO="$(basename "$(dirname "$COMUM")")"; else REPO="$(basename "$PROJ")"; fi
OCULTOS="$PREFIXO/srv/balcao-ocultos/$REPO"
PARECERES="$PREFIXO/srv/balcao-pareceres/$REPO"

relatorio=()
avisos=()
linha() { relatorio+=("$1"); }
aviso() { avisos+=("AVISO: $1"); }

# ---------- 1. ferramentas da jaula (antes de mudar qualquer coisa) ----------
indisponivel() {
  echo "jaula indisponível: $1" >&2
  echo "O balcão não funciona nesta máquina sem unshare (namespaces de mount/net/ipc/pid), setpriv e runuser." >&2
  echo "Em contêiner Docker isso costuma exigir --cap-add SYS_ADMIN (ou --privileged) e seccomp que permita unshare." >&2
  exit 1
}
# Item 9: sem algum destes binários a jaula do juiz não sobe e todo GREEN com ocultos viraria pane.
for f in mount unshare setpriv runuser; do
  case "$f" in mount) pacote=mount ;; *) pacote=util-linux ;; esac
  command -v "$f" >/dev/null 2>&1 || indisponivel "comando '$f' não encontrado: falta o pacote $pacote (ex.: apt-get install $pacote)"
done
if ! unshare --mount --net --ipc --pid --fork --kill-child --mount-proc true 2>/tmp/.balcao-instalar-err.$$; then
  err="$(cat /tmp/.balcao-instalar-err.$$ 2>/dev/null)"; rm -f /tmp/.balcao-instalar-err.$$
  indisponivel "unshare --mount --net --ipc --pid --fork --kill-child --mount-proc true falhou: ${err:-sem mensagem}"
fi
rm -f /tmp/.balcao-instalar-err.$$
linha "jaula (unshare mount/net/ipc/pid + mount-proc): ok"

# ---------- 2. usuários de sistema ----------
NOLOGIN="$(command -v nologin || echo /usr/sbin/nologin)"
for u in balcao juiz; do
  if id -u "$u" >/dev/null 2>&1; then
    linha "usuário $u: já existe (uid $(id -u "$u"))"
  elif useradd -r -M -d /nonexistent -s "$NOLOGIN" "$u"; then
    linha "usuário $u: criado (uid $(id -u "$u"), sem login)"
  else
    echo "erro: não consegui criar o usuário $u" >&2; exit 1
  fi
done

# balcao e juiz não podem ter rota de privilégio: zero regras de sudo e fora de grupos
# que dão root na prática. Falha fechada: saída do sudo que não dá para ler também recusa.
for u in balcao juiz; do
  if command -v sudo >/dev/null 2>&1; then
    s="$(LC_ALL=C sudo -n -l -U "$u" 2>&1)"
    if printf '%s\n' "$s" | grep -q "is not allowed to run sudo"; then :
    elif printf '%s\n' "$s" | grep -q "may run the following"; then
      echo "erro: o usuário $u tem regras de sudo; remova-as antes de instalar:" >&2
      printf '%s\n' "$s" | sed -n '/may run the following/,$p' | tail -n +2 >&2; exit 1
    else
      echo "erro: não consegui conferir o sudo do usuário $u (saída inesperada de 'sudo -l -U $u'):" >&2
      printf '%s\n' "$s" >&2; exit 1
    fi
  fi
  grupos=" $(id -nG "$u") "
  for g in docker disk lxd adm root kvm shadow; do
    case "$grupos" in *" $g "*) echo "erro: o usuário $u pertence ao grupo $g (dá acesso de root na prática); tire-o do grupo: gpasswd -d $u $g" >&2; exit 1;; esac
  done
  linha "usuário $u: sem sudo e fora de docker/disk/lxd/adm/root/kvm/shadow"
done

# setpriv e runuser de verdade, com os usuários já existentes.
setpriv --reuid juiz --regid juiz --clear-groups --no-new-privs true 2>/dev/null \
  || indisponivel "setpriv --reuid juiz --regid juiz --clear-groups --no-new-privs true falhou"
unshare --mount --net --ipc --pid --fork --kill-child --mount-proc \
  setpriv --reuid juiz --regid juiz --clear-groups --no-new-privs true 2>/dev/null \
  || indisponivel "jaula completa (unshare + setpriv como juiz) falhou"
runuser -u balcao -- true 2>/dev/null || indisponivel "runuser -u balcao -- true falhou"
linha "setpriv (juiz, no-new-privs) e runuser (balcao): ok"

# ---------- 3. pastas de ocultos e pareceres ----------
for d in "$OCULTOS" "$PARECERES"; do
  if [ -d "$d" ]; then estado="já existia"; else mkdir -p "$d" || { echo "erro: mkdir $d" >&2; exit 1; }; estado="criada"; fi
  chown root:root "$d" && chmod 0700 "$d" || { echo "erro: chown/chmod $d" >&2; exit 1; }
  linha "$d: $estado, root:root 0700"
done

# ---------- 4. projeto: dono root, balcao lê e não grava ----------
chown -R root:root "$PROJ" && chmod -R go-w,o+rX "$PROJ" || { echo "erro: chown/chmod em $PROJ" >&2; exit 1; }
linha "projeto $PROJ: dono root, go-w, o+rX"
if runuser -u balcao -- test -r "$PROJ/tools/instalar.sh" 2>/dev/null; then
  linha "balcao lê o projeto: sim"
else
  linha "balcao lê o projeto: NÃO"
  bloqueio=""; d="$PROJ"
  while [ "$d" != "/" ]; do d="$(dirname "$d")"; runuser -u balcao -- test -x "$d" 2>/dev/null || bloqueio="$d"; done
  aviso "o usuário balcao não chega ao projeto${bloqueio:+ (bloqueado em $bloqueio, falta o+x)}. O balcão não funciona assim: mova o projeto ou dê o+x nos diretórios acima dele (ex.: chmod o+x ${bloqueio:-<dir>})."
fi
if [ -n "$COMUM" ] && [ "${COMUM#"$PROJ"/}" = "$COMUM" ]; then
  # worktree: o .git comum fica fora do projeto; o git do balcao precisa lê-lo.
  if ! runuser -u balcao -- git -c safe.directory='*' -C "$PROJ" rev-parse HEAD >/dev/null 2>&1; then
    aviso "o projeto é um worktree e o balcao não lê o .git comum ($COMUM): 'consultar' com git não vai funcionar."
  fi
fi
if runuser -u balcao -- sh -c ": >> \"\$1\"" x "$PROJ/tools/instalar.sh" 2>/dev/null; then
  aviso "o usuário balcao consegue gravar no projeto — confira ACLs (getfacl -R $PROJ)."
fi

# ---------- 5. o usuário do agente não pode ter rota de execução ----------
if ! id -u "$AGENTE" >/dev/null 2>&1; then
  aviso "o usuário do agente '$AGENTE' não existe nesta máquina; não deu para conferir se ele tem sudo."
else
  regras=""
  if command -v sudo >/dev/null 2>&1; then
    saida_sudo="$(sudo -n -l -U "$AGENTE" 2>&1)"
    if printf '%s\n' "$saida_sudo" | grep -q "may run the following"; then
      regras="$(printf '%s\n' "$saida_sudo" | sed -n '/may run the following/,$p' | tail -n +2 | sed 's/^ */      /')"
    fi
  fi
  grupos=" $(id -nG "$AGENTE") "
  for g in sudo wheel admin; do case "$grupos" in *" $g "*) regras="${regras}${regras:+$'\n'}      membro do grupo $g";; esac; done
  [ "$(id -u "$AGENTE")" -eq 0 ] && regras="${regras}${regras:+$'\n'}      uid 0 (é root)"
  if [ -n "$regras" ]; then
    aviso "o usuário do agente '$AGENTE' tem sudo:
$regras
  O balcão só vale se o agente não tiver NENHUMA rota de execução (Bash, sudo, hooks, MCP próprio...).
  Depois de instalar: tire o sudo do agente, deixando SÓ a regra exata que sobe o balcão (o \`sudo -n\`
  do .mcp.json precisa dela; o sudo compara os argumentos literalmente, então ela tem de ser idêntica
  aos args do .mcp.json). Prefira caminhos absolutos nos dois lugares — com \`tools/balcao.js\` relativo,
  a regra vale para qualquer tools/balcao.js no diretório corrente:
      $AGENTE ALL=(root) NOPASSWD: $(command -v node || echo /usr/bin/node) $PROJ/tools/balcao.js
  ou rode o agente com managed-settings de dono root com allowManagedHooksOnly (hooks só do administrador)."
  else
    linha "usuário do agente $AGENTE: sem sudo"
  fi
fi

# ---------- relatório ----------
NODE="$(command -v node || true)"
echo "===== RELATÓRIO instalar.sh ====="
echo "projeto:   $PROJ"
echo "repo:      $REPO"
[ -n "$PREFIXO" ] && echo "prefixo:   $PREFIXO (raiz falsa para /srv)"
for l in "${relatorio[@]}"; do echo "- $l"; done
if [ -n "$NODE" ]; then
  echo "node:      $NODE ($("$NODE" -v 2>/dev/null))"
  echo ".mcp.json sugerido (na raiz do projeto):"
  printf '  {"mcpServers":{"balcao":{"command": "sudo","args":["-n", "%s","tools/balcao.js"]}}}\n' "$NODE"
  echo "  (o sudoers do agente tem de casar literalmente com esses args; com caminho absoluto, que é mais estrito:"
  printf '   {"mcpServers":{"balcao":{"command": "sudo","args":["-n", "%s","%s/tools/balcao.js"]}}} )\n' "$NODE" "$PROJ"
else
  aviso "node não encontrado no PATH do root; instale o node (>= 20) e use o caminho absoluto no .mcp.json."
fi
echo "Antes do primeiro uso, rode na raiz do projeto: node tools/balcao.test.js  e  bash tools/sabotar.sh"
for a in "${avisos[@]}"; do echo "$a"; done
echo "===== FIM (exit 0) ====="
exit 0
