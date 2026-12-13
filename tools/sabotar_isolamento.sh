#!/bin/bash
# HOSTLIMPO: cada job do executor (tools/sabotar.sh) tem de rodar com o /var/lib PRIVADO dele. Uma sabotagem que
# faz o entregar gravar no registro padrão (/var/lib/balcao-entregas) não pode chegar ao host nem a outro job — na
# nuvem o ORIGINAL e o CONTROLE da mesma máquina viam essa escrita e quebravam por A4.1.10.
# Reprodução barata (segundos): numa cópia do worktree, a suíte do balcão vira um LEITOR (anota o estado de
# /var/lib/balcao-entregas, espera o escritor e confere de novo — a A4.1.10 em miniatura) e a suíte do entregar
# vira um ESCRITOR (grava em /var/lib/balcao-entregas, como a sabotagem "A4.1.1 head sem a regex hex40" fazia).
# O executor da cópia roda num sandbox de fora (namespace de montagem + overlay em /var/lib), então nem o executor
# quebrado (ou a trava que desliga o isolamento) toca o /var/lib real da máquina.
# Uso: tools/sabotar_isolamento.sh [pasta do worktree a testar; padrão: este]. Sai 0 se o executor isola.
# Saída: "ISOLAMENTO_OK" ou "ISOLAMENTO_FALHOU: <motivo>" (+ a saída do executor indentada).
cd "$(dirname "$0")/.." || exit 2
ALVO="$(cd "${1:-.}" && pwd -P)" || exit 2
SAB='A4.1.1 head sem a regex hex40'                  # job do tipo entr: roda tools/entregar.test.js
w="$(mktemp -d)" || exit 2; marca="$(mktemp -d)" || exit 2
trap 'rm -rf "$w" "$marca"' EXIT
cp -a "$ALVO/." "$w/" && rm -rf "$w/.git" || { echo "ISOLAMENTO_FALHOU: cópia"; exit 1; }
grep -qF "sabota_entr \"$SAB\"" "$w/tools/sabotar.sh" || { echo "ISOLAMENTO_FALHOU: sabotagem '$SAB' sumiu do sabotar.sh"; exit 1; }

cat > "$w/tools/balcao.test.js" <<'EOF'
// LEITOR (stub do ORIGINAL/CONTROLE): /var/lib/balcao-entregas não pode mudar enquanto outro job escreve.
const fs = require('fs'); const D = '/var/lib/balcao-entregas'; const M = process.env.ISOLA_MARCA;
const estado = () => { try { const s = fs.lstatSync(D); return [s.ino, s.mtimeMs, s.mode, fs.readdirSync(D).sort()].join(':'); } catch (e) { return 'ausente'; } };
const dorme = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// JAULA-SUB: a base da jaula do juiz (balcao.js JAULA_BASE) remonta só leitura cada montagem do mountinfo e falha
// fechada (97) se alguma não remontar. Uma submontagem de /var/lib escondida pelo overlay do job aparece no
// mountinfo mas não é alcançável pelo caminho: todo GREEN virava "jaula indisponível" (ORIGINAL_QUEBRADO).
const jaula = require('child_process').spawnSync('unshare', ['--mount', 'sh', '-c', 'mount --make-rprivate / || exit 97\n' +
  'for m in $(awk \'{print $5}\' /proc/self/mountinfo | sort -u); do mount -o remount,bind,ro "$m" 2>/dev/null || { echo "$m"; exit 97; }; done'], { encoding: 'utf8' });
if (jaula.status !== 0) { console.log('FALHA- jaula base no job: montagem não remonta só leitura: ' + (jaula.stdout || '').trim() + ' (rc=' + jaula.status + ')'); process.exit(1); }
const antes = estado();
fs.appendFileSync(M + '/leitores', 'l\n');
for (const t = Date.now() + 60000; !fs.existsSync(M + '/escreveu') && Date.now() < t;) dorme(50);
if (!fs.existsSync(M + '/escreveu')) { console.log('FALHA- isolamento: o escritor não escreveu em 60 s'); process.exit(1); }
if (estado() !== antes) { console.log('FALHA- A4.1.10: a suíte mexeu em /var/lib/balcao-entregas do host'); process.exit(1); }
console.log('ok   - leitor: /var/lib/balcao-entregas intacto');
EOF
cat > "$w/tools/entregar.test.js" <<'EOF'
// ESCRITOR (stub da sabotagem): grava no registro padrão depois que os dois leitores anotaram o estado.
const fs = require('fs'); const D = '/var/lib/balcao-entregas'; const M = process.env.ISOLA_MARCA;
const dorme = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const leitores = () => { try { return fs.readFileSync(M + '/leitores', 'utf8').split('\n').filter(Boolean).length; } catch (e) { return 0; } };
for (const t = Date.now() + 60000; leitores() < 2 && Date.now() < t;) dorme(50);
fs.mkdirSync(D, { recursive: true, mode: 0o700 }); fs.writeFileSync(D + '/intruso.lock', '');
fs.writeFileSync(M + '/escreveu', '');
console.log('FALHA- escritor: gravou em ' + D + '/intruso.lock'); process.exit(1);
EOF

# Sandbox de fora: /var/lib vira overlay (camada de cima num tmpfs) só neste namespace; o executor da cópia roda
# dentro e o estado de /var/lib/balcao-entregas desse /var/lib é conferido antes/depois.
out="$(ISOLA_MARCA="$marca" SABOTAR_META_INTERNO=1 SABOTAR_SO="^${SAB//./\\.}\$" \
  unshare -m --propagation private -- bash -c '
  for m in $(awk '"'"'$5 ~ "^/var/lib/" {print $5}'"'"' /proc/self/mountinfo | sort -ru); do umount -l "$m" 2>/dev/null; done
  v="$(mktemp -d)" && mount -t tmpfs -o mode=0700 tmpfs "$v" && mkdir "$v/up" "$v/wk" &&
    mount -t overlay overlay -o "lowerdir=/var/lib,upperdir=$v/up,workdir=$v/wk" /var/lib || { echo "SANDBOX_FALHOU"; exit 97; }
  # JAULA-SUB: submontagem em /var/lib, como a /var/lib/claude-uploads/<id>.disk que a nuvem monta no host.
  mkdir -p /var/lib/sabotar-isola-sub && mount -t tmpfs tmpfs /var/lib/sabotar-isola-sub || { echo "SANDBOX_FALHOU"; exit 97; }
  est() { find /var/lib/balcao-entregas -printf "%i %M %T@ %p\n" 2>&1 | sort; }
  antes="$(est)"; bash "$1/tools/sabotar.sh"; rc=$?
  [ "$(est)" = "$antes" ] || echo "SANDBOX_MEXIDO: o /var/lib/balcao-entregas de fora mudou"
  umount -l /var/lib; umount -l "$v"; rmdir "$v"; exit $rc' isola "$w" 2>&1)"; rc=$?

motivo=""
grep -q '^SANDBOX_FALHOU' <<<"$out" && motivo="sandbox de fora não montou (unshare/overlay)"
[ -z "$motivo" ] && grep -q '^SANDBOX_MEXIDO' <<<"$out" && motivo="um job gravou no /var/lib/balcao-entregas de fora (host)"
[ -z "$motivo" ] && grep -q 'FALHA- jaula base no job' <<<"$out" && motivo="submontagem de /var/lib escondida no job quebra a jaula do juiz"
[ -z "$motivo" ] && grep -q '^ORIGINAL_QUEBRADO' <<<"$out" && motivo="o ORIGINAL viu a escrita de outro job"
[ -z "$motivo" ] && grep -q '^RUNNER_FALHOU' <<<"$out" && motivo="RUNNER_FALHOU no executor"
[ -z "$motivo" ] && ! grep -qxF "mordeu: $SAB" <<<"$out" && motivo="o escritor não rodou como sabotagem mordida"
[ -z "$motivo" ] && [ ! -f "$marca/escreveu" ] && motivo="o escritor não escreveu"
[ -z "$motivo" ] && [ "$(grep -c . "$marca/leitores" 2>/dev/null)" != 2 ] && motivo="os dois leitores (original e controle) não rodaram"
[ -z "$motivo" ] && { [ "$rc" -ne 0 ] || ! tail -n 1 <<<"$out" | grep -q "^SABOTAGENS_PARCIAIS_OK"; } && motivo="executor saiu $rc"
if [ -n "$motivo" ]; then echo "ISOLAMENTO_FALHOU: $motivo"; printf '%s\n' "$out" | sed 's/^/  /'; exit 1; fi
echo "ISOLAMENTO_OK"
