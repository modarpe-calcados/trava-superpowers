#!/bin/bash
# t17_endereco.sh — o kit vai para um repositório PÚBLICO: nenhum arquivo dele leva endereço de serviço do dono.
# Varre kit_nuvem/ e tools/ (tudo que é publicado), conteúdo e nome. Só mostra arquivo:linha, nunca o endereço achado.
#   sem_dominio_de_worker: o domínio dos Workers da Cloudflare (e os outros de hospedagem), com ou sem https://
#   so_hosts_conhecidos: todo host de URL é documentação/registro público da lista, ou nome que não existe na internet
# Uso: bash kit_nuvem/testes/t17_endereco.sh. Saída "ok: <caso>" / "FALHOU: <caso> - <motivo>".
source "$(dirname "$0")/comum.sh"
saida="$(node - "$KIT/.." <<'JS'
const fs = require("fs"), path = require("path"), raiz = path.resolve(process.argv[2])
// Os nomes são montados em pedaços: este arquivo também é publicado e varrido.
const HOSPEDAGEM = ["workers", "pages", "r2"].map(n => n + "." + "dev").concat(["trycloudflare", "ngrok"].map(n => n + "." + "com"))
const PUBLICOS = ["github.com", "api.github.com", "codeload.github.com", "json-schema.org", "code.claude.com", "claude.ai", "registry.npmjs.org"]
const LOCAL = /^(\d+\.\d+\.\d+\.\d+|localhost|host\.docker\.internal|[^.]+|.+\.(invalid|local))$/i
const arquivos = []
const anda = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
  if (e.name === "node_modules" || e.name === ".git") continue
  const p = path.join(d, e.name); e.isDirectory() ? anda(p) : arquivos.push(p) } }
anda(path.join(raiz, "kit_nuvem")); anda(path.join(raiz, "tools"))
if (arquivos.length < 50) { console.log("VARREDURA só achou " + arquivos.length + " arquivos"); process.exit() }
for (const p of arquivos) {
  const nome = path.relative(raiz, p), texto = fs.lstatSync(p).isSymbolicLink() ? fs.readlinkSync(p) : fs.readFileSync(p, "latin1")
  ;[nome, ...texto.split("\n")].forEach((l, i) => {
    const onde = nome + ":" + i
    if (HOSPEDAGEM.some(h => l.toLowerCase().includes(h))) console.log("DOMINIO " + onde)
    for (const m of l.matchAll(/https?:\/\/(?:[^\s\/@"'`]*@)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)/gi))
      if (!PUBLICOS.includes(m[1].toLowerCase()) && !LOCAL.test(m[1])) console.log("HOST " + onde)
  })
}
JS
)" || saida="VARREDURA quebrou"
confere() { # <caso> <prefixo>
  local r; r="$(printf '%s\n' "$saida" | grep -E "^($2|VARREDURA) " | cut -d' ' -f2- | sort -u | tr '\n' ' ')"
  if [ -n "$r" ]; then falha "$1" "endereço em: $r"; else ok "$1"; fi
}
confere sem_dominio_de_worker DOMINIO
confere so_hosts_conhecidos HOST
fim
