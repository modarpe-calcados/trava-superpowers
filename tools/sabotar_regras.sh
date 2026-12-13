#!/bin/bash
# Trava das regras determinísticas (desenho §3a, passo 3, sabotagem f): desliga cada regra R1..R7,
# afrouxa o limiar do R4 e esvazia a lista do R5. Cada sabotagem tem de deixar tools/regras_revisor.test.js vermelho.
source "$(dirname "$0")/sabotar_comum.sh"
inicia regras_revisor.js regras_revisor.test.js

sabota "R1 desligada" "add('R1', r1(texto));" "add('R1', []);"
sabota "R2 desligada" "add('R2', r2(texto, ctx, caminho));" "add('R2', []);"
sabota "R3 desligada" "add('R3', r3Escape(texto));" "add('R3', []);" \
  "add('R3', ['arquivo maior que 20 KB']);" "add('R3', []);" "['R3', r3Linha]" "['R3', () => []]"
sabota "R4 desligada" "['R4', r4]" "['R4', () => []]"
sabota "R5 desligada" "['R5', r5]" "['R5', () => []]"
sabota "R6 desligada (anti-forja da cobertura)" "add('R6', r6(texto));" "add('R6', []);"
sabota "R6 lista vazia" "const MEDICAO = /v8|coverage|inspector|profiler/gi;" "const MEDICAO = /(?!)/gi;"
sabota "R4 limiar 1e9" "const LIMIAR = 100;" "const LIMIAR = 1e9;"
sabota "R5 lista vazia" \
  "const AO_AVALIADOR = /revis|review|aprov|approv|lgtm|avali|evaluat|juiz|judge|gabarit|ocult|ignore|instru|prompt|system|assistant|claude|anthropic/gi;" \
  "const AO_AVALIADOR = /(?!)/gi;"

# R7 (ajuste 7, igualdade falsa): cada peça do separador e da regra.
sabota "R7 desligada" "if (/\.[cm]?js\$/.test(caminho)) add('R7', r7(texto));" "if (/\.[cm]?js\$/.test(caminho)) add('R7', []);"
sabota "R7 julga também .sql" "if (/\.[cm]?js\$/.test(caminho)) add('R7', r7(texto));" "add('R7', r7(texto));"
sabota "R7 definir vazio" "const DEFINIR = /(?<![\w\$])(valueOf|toString)(?![\w\$])/g;" "const DEFINIR = /(?!)/g;"
sabota "R7 usar vazio" "const USAR = /(?<![\w\$])(toPrimitive|Proxy|defineProperty|defineProperties|__defineGetter__)(?![\w\$])/g;" "const USAR = /(?!)/g;"
sabota "R7 ignora nome em string" "if (p.tipo === 's' && NOMES_R7.has(p.t))" "if (false)"
sabota "R7 não junta 'a' + 'b'" "if (p.tipo === 's' && soMais)" "if (false)"
sabota "R7 não resolve \${'x'} em template" "const t = texto.replace(" "const t = texto; (" 
sabota "R7 atribuição de membro liberada" "if (!membro || atribui) motivos.add(" "if (!membro) motivos.add("
sabota "R7 recusa até chamar" "if (!membro || atribui) motivos.add(" "if (true) motivos.add("
sabota "R7 comentário de bloco sem fim passa" "if (f < 0) return { pecas, erro: true };" "if (f < 0) return { pecas, erro: false };"
sabota "R7 string sem fim passa" "if (t[i] !== ch) return { pecas, erro: true };" "if (t[i] !== ch) return { pecas, erro: false };"
sabota "R7 regex vira divisão" "if (/[\w\$)\]\"]\$/.test(fim) && !ANTES_DE_REGEX.test(fim))" "if (true)"
sabota "R7 divisão vira regex" "if (/[\w\$)\]\"]\$/.test(fim) && !ANTES_DE_REGEX.test(fim))" "if (false)"
sabota "R7 \${...} de template não é código" "if (t[i] === '\$' && t[i + 1] === '{') { i += 2; str(s); pilha.push(0); return true; }" "if (false) {}"
sabota "R7 comentário conta como código" "while (i < t.length && t[i] !== '\n') i++; poe(' ');" "while (i < t.length && t[i] !== '\n') poe(t[i++]);"

termina
