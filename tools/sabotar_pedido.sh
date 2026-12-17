#!/bin/bash
# Trava do pedido ao revisor (desenho §2, §3b, passo 5, T7). Cada sabotagem tem de deixar tools/revisor_pedido.test.js vermelho.
source "$(dirname "$0")/sabotar_comum.sh"
# O teste do pedido também confere o revisor_prompt.md (AJDR D1/R1): a cópia precisa dele ao lado.
cp "$_TOOLS/revisor_prompt.md" "$_tmp/"
inicia revisor_pedido.js revisor_pedido.test.js

TESTE="'## teste do RED\n' + texto(e.teste),"
sabota "(d) repassa a justificativa do autor" "$TESTE" "'## justificativa\n' + texto(e.justificativa), $TESTE"
sabota "repassa a saída do teste visível" "$TESTE" "'## saída do teste\n' + texto(e.saidaTeste), $TESTE"
sabota "repassa os ocultos" "$TESTE" "JSON.stringify(e.ocultos), $TESTE"
sabota "nonce gerado antes do conteúdo" \
  "const sistema = e.sistema;" "const sistema = e.sistema; const nonceAntes = String(gerarNonce());" \
  "const nonce = sortearNonce(gerarNonce, [doAutor, spec, sistema]);" "const nonce = nonceAntes;"
sabota "sem checar colisão do nonce com o conteúdo" \
  "if (!conteudos.some(c => c.includes(nonce))) break;" "break;"
sabota "nonce de 64 bits" "const BITS_NONCE = 128;" "const BITS_NONCE = 64;" "/^[0-9a-f]{32}\$/" "/^[0-9a-f]{16}\$/"
sabota "aceita nonce de qualquer formato" "if (!/^[0-9a-f]{32}\$/.test(nonce))" "if (false)"
sabota "fechamento sem o nonce" "\`</dados_nao_confiaveis id=\"\${nonce}\">\`," "'</dados_nao_confiaveis>',"
sabota "teste do RED fora do bloco não confiável" \
  "    '## teste do RED\n' + texto(e.teste),
" "" \
  "    spec," "    spec, texto(e.teste),"
sabota "prompt_sha256 só do usuario" "sha256(JSON.stringify({ sistema, usuario }))" "sha256(usuario)"
sabota "sistema vazio aceito" "if (typeof e.sistema !== 'string' || e.sistema === '') throw" "if (false) throw"

# AJDR R3: o "discordo" do autor vai ao revisor (número, texto do ponto e motivo), dentro do bloco não confiável.
sabota "R3 discordância fora do pedido" "...(Array.isArray(e.discordancias) && e.discordancias.length ?" "...(false ?"
sabota "R3 lista vazia ganha seção" " && e.discordancias.length ?" " ?"
sabota "R3 sem o motivo do autor" "\nmotivo do autor: \${texto(d.motivo)}" ""
sabota "R3 sem o texto do ponto" "\${Number(d.ponto)}: \${texto(d.texto)}" "\${Number(d.ponto)}:"
sabota "R3 campo extra passa" "\nmotivo do autor: \${texto(d.motivo)}" "\nmotivo do autor: \${texto(d.motivo)} \${JSON.stringify(d)}"
sabota "R3 discordância fora do bloco não confiável" \
  "    ...(Array.isArray(e.discordancias)" "    ...(false" \
  "    spec," "    spec, ...(Array.isArray(e.discordancias) ? e.discordancias.map(d => 'discordou ponto ' + d.ponto + ' ' + d.texto + ' ' + d.motivo) : []),"
sabota "CR2 correções (teste do 1º RED, diff, motivos) fora do pedido" "    ...(e.correcoes && typeof e.correcoes === 'object' ?" "    ...(false ?"

termina
