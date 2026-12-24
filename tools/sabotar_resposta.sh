#!/bin/bash
# Trava da interpretação da resposta do revisor (desenho §1, §3d, passo 6, T5), no formato REAL do CLI
# (structured_output; ver formato_cli_revisor.md). Cada sabotagem tem de deixar tools/revisor_resposta.test.js vermelho.
source "$(dirname "$0")/sabotar_comum.sh"
inicia revisor_resposta.js revisor_resposta.test.js revisor_cli.js

sabota "(c) aceita a string \"true\"" \
  "if (typeof v.aprovado !== 'boolean')" "if (typeof v.aprovado !== 'boolean' && v.aprovado !== 'true')" \
  "if (v.aprovado === true)" "if (v.aprovado === true || v.aprovado === 'true')"
sabota "aprova com aprovado:false" "if (v.aprovado === true)" "if (v.aprovado === true || v.aprovado === false)"
sabota "ignora stop_reason" "if (resposta.stop_reason !== FIM_NORMAL)" "if (false)"
sabota "aceita end_turn" "if (resposta.stop_reason !== FIM_NORMAL)" \
  "if (resposta.stop_reason !== FIM_NORMAL && resposta.stop_reason !== 'end_turn')"
sabota "aceita refusal" "if (resposta.stop_reason !== FIM_NORMAL)" \
  "if (resposta.stop_reason !== FIM_NORMAL && resposta.stop_reason !== 'refusal')"
sabota "ignora type" "if (resposta.type !== 'result')" "if (false)"
sabota "ignora subtype" "if (resposta.subtype !== 'success')" "if (false)"
sabota "aceita erro de saída estruturada" "if (resposta.subtype !== 'success')" \
  "if (resposta.subtype !== 'success' && resposta.subtype !== 'error_max_structured_output_retries')"
sabota "ignora is_error" "if (resposta.is_error !== false)" "if (false)"
sabota "is_error frouxo (falsy)" "if (resposta.is_error !== false)" "if (resposta.is_error)"
sabota "lê \"result\" (string) em vez de structured_output" \
  "const v = resposta.structured_output;" "let v; try { v = JSON.parse(resposta.result); } catch (e) { v = null; }"
sabota "cai no \"result\" quando falta structured_output" \
  "const v = resposta.structured_output;" "let v = resposta.structured_output; if (v === undefined) { try { v = JSON.parse(resposta.result); } catch (e) { v = null; } }"
sabota "parseia structured_output string" \
  "const v = resposta.structured_output;" "let v = resposta.structured_output; if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }"
sabota "aceita structured_output lista" "if (!ehObjeto(v))" "if (v === null || typeof v !== 'object')"
sabota "aceita campo extra" "chaves.length !== CAMPOS.length || " ""
sabota "sem limite de itens em motivos" " || v.motivos.length > MAX_MOTIVOS" ""
sabota "11 motivos" "const MAX_MOTIVOS = 10;" "const MAX_MOTIVOS = 11;"
sabota "motivo de 301 chars" "const MAX_CHARS_MOTIVO = 300;" "const MAX_CHARS_MOTIVO = 301;"
sabota "motivo não-string" "typeof m === 'string' && " ""
sabota "motivos não copiados" "const motivos = v.motivos.slice();" "const motivos = v.motivos;"
sabota "recusa sem os motivos (registro perde o parecer)" "return { resultado: 'recusado', motivos, pontos };" "return { resultado: 'recusado', motivos: [], pontos };"
sabota "indisponível sem causa" "const indisponivel = (causa) => ({ resultado: 'indisponivel', causa });" \
  "const indisponivel = (causa) => ({ resultado: 'indisponivel' });"

# AJDR R1: pontos numerados (bloqueante|nit, texto 1..200); o autor vê só os bloqueantes.
sabota "R1 sem limite de pontos" " || v.pontos.length > MAX_PONTOS)" ")"
sabota "R1 ponto com campo extra" "Object.keys(p).length === ('mantem' in p ? 3 : 2) && " ""
sabota "R1 tipo de ponto livre" "TIPOS_PONTO.includes(p.tipo) &&" "typeof p.tipo === 'string' &&"
sabota "R1 ponto de texto vazio" "p.texto.length >= 1 && " ""
sabota "R1 ponto de 201 chars" "p.texto.length <= MAX_CHARS_PONTO && " "p.texto.length <= MAX_CHARS_PONTO + 1 && "
sabota "R1 numeração a partir de 0" "({ n: i + 1," "({ n: i,"
sabota "R1 aprovado com bloqueante" "if (bloqueantes) return indisponivel('aprovado com ponto bloqueante');" ""
sabota "R1 recusa sem bloqueante" "if (!bloqueantes) return indisponivel('recusado sem ponto bloqueante');" ""
sabota "R1 recusa sem os pontos" "return { resultado: 'recusado', motivos, pontos };" "return { resultado: 'recusado', motivos, pontos: [] };"

# AJDR R3: `mantem` (número 1..10 do ponto discordado que o revisor mantém), só em bloqueante, devolvido no ponto.
sabota "R3 mantem 0 aceito" "p.mantem >= 1 && " ""
sabota "R3 mantem 11 aceito" "p.mantem <= MAX_PONTOS)" "p.mantem <= MAX_PONTOS + 1)"
sabota "R3 mantem não inteiro" "Number.isInteger(p.mantem)" "typeof p.mantem === 'number'"
sabota "R3 mantem num nit" "p.tipo === 'bloqueante' && Number.isInteger" "Number.isInteger"
sabota "R3 mantem com campo extra" "('mantem' in p ? 3 : 2)" "('mantem' in p ? Object.keys(p).length : 2)"
sabota "R3 mantem não devolvido" "'mantem' in p ? { mantem: p.mantem } : {}" "{}"
sabota "R3 mantem recusado" " && mantemValido(p);" " && !('mantem' in p);"

termina
