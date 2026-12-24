'use strict';
// Passo 6 do desenho (§1 "Falha = recusa" e §3d "Saída estrita"): interpreta a resposta do revisor.
// Formato REAL do CLI (`claude -p --json-schema ... --output-format json`, medido em formato_cli_revisor.md):
// UM objeto { type:'result', subtype:'success', is_error:false, stop_reason:'tool_use', structured_output:{...}, result:'...' }.
// A saída estruturada chega por ferramenta, por isso o fim normal é 'tool_use' (não 'end_turn').
// Lê SÓ structured_output (objeto). O campo "result" (string JSON) nunca é lido nem parseado: sem JSON.parse de
// texto do modelo, some o risco de chave duplicada ('{"aprovado":false,...,"aprovado":true}').
// Puro: sem rede, sem relógio, sem estado, nunca lança. Qualquer coisa fora do formato estrito dá 'indisponivel'.
// O único 'aprovado' sai de aprovado === true. `causa` e `motivos` vão para o registro do parecer, NUNCA para o autor.
// R1 (AJDR): `pontos` = até 10 { tipo: 'bloqueante'|'nit', texto: 1..200 chars }, numerados aqui pela ordem do
// revisor (n = posição + 1). Do autor, o balcão mostra só o texto dos bloqueantes. Recusa sem bloqueante (nada a
// responder) e aprovação com bloqueante (contradição) são respostas incoerentes: 'indisponivel'.
// v10 A: o modelo EFETIVO (chaves de modelUsage) tem de ser exatamente o do revisor (MODELO_REVISOR), a mesma regra do
// verificar_revisao.js; outro, ausente, vazio ou com modelo a mais dá 'indisponivel' com causa 'modelo_efetivo: ...'.
const { MODELO_REVISOR } = require('./revisor_cli');
const FIM_NORMAL = 'tool_use';
const MAX_MOTIVOS = 10;
const MAX_CHARS_MOTIVO = 300;
const MAX_PONTOS = 10;
const MAX_CHARS_PONTO = 200;
const TIPOS_PONTO = ['bloqueante', 'nit'];
const CAMPOS = ['aprovado', 'motivos', 'pontos'];

const indisponivel = (causa) => ({ resultado: 'indisponivel', causa });
const ehObjeto = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

// Comum às duas respostas (código e plano), numa só cópia: cada regra tem um único lugar (e uma única âncora nas
// sabotagens de tools/sabotar_resposta.sh), valendo para os dois caminhos.
// Envelope do CLI → { v } (structured_output objeto) ou { erro } (indisponível).
function lerEnvelope(resposta) {
  if (!ehObjeto(resposta)) return { erro: indisponivel('resposta não é objeto') };
  if (resposta.type !== 'result') return { erro: indisponivel('type: ' + String(resposta.type).slice(0, 50)) };
  if (resposta.subtype !== 'success') return { erro: indisponivel('subtype: ' + String(resposta.subtype).slice(0, 50)) };
  if (resposta.is_error !== false) return { erro: indisponivel('is_error: ' + String(resposta.is_error).slice(0, 50)) };
  if (resposta.stop_reason !== FIM_NORMAL) return { erro: indisponivel('stop_reason: ' + String(resposta.stop_reason).slice(0, 50)) };
  const v = resposta.structured_output;
  if (!ehObjeto(v)) return { erro: indisponivel('structured_output não é objeto') };
  const usados = Object.keys(ehObjeto(resposta.modelUsage) ? resposta.modelUsage : {});
  if (usados.length !== 1 || usados[0] !== MODELO_REVISOR) {
    return { erro: indisponivel('modelo_efetivo: modelUsage traz ' + JSON.stringify(usados).slice(0, 150) + ' (esperado só ' + MODELO_REVISOR + ')') };
  }
  return { v };
}
// motivos: lista de até MAX_MOTIVOS strings de até MAX_CHARS_MOTIVO → null, senão o indisponível.
function erroMotivos(v) {
  if (!Array.isArray(v.motivos) || v.motivos.length > MAX_MOTIVOS) return indisponivel('motivos não é lista de até ' + MAX_MOTIVOS);
  if (!v.motivos.every((m) => typeof m === 'string' && m.length <= MAX_CHARS_MOTIVO)) {
    return indisponivel('motivo não é string de até ' + MAX_CHARS_MOTIVO + ' chars');
  }
  return null;
}

function interpretarResposta(resposta) {
  const env = lerEnvelope(resposta);
  if (env.erro) return env.erro;
  const v = env.v;

  const chaves = Object.keys(v);
  if (chaves.length !== CAMPOS.length || !CAMPOS.every((c) => chaves.includes(c))) {
    return indisponivel('campos fora do schema: ' + chaves.slice(0, 5).join(',').slice(0, 100));
  }
  if (typeof v.aprovado !== 'boolean') return indisponivel('aprovado não é boolean');
  const em = erroMotivos(v);
  if (em) return em;

  if (!Array.isArray(v.pontos) || v.pontos.length > MAX_PONTOS) return indisponivel('pontos não é lista de até ' + MAX_PONTOS);
  // R3 (AJDR): `mantem` opcional, só em bloqueante: número (1..MAX_PONTOS) do ponto discordado que o revisor mantém.
  const mantemValido = (p) => !('mantem' in p) || (p.tipo === 'bloqueante' && Number.isInteger(p.mantem) && p.mantem >= 1 && p.mantem <= MAX_PONTOS);
  const pontoValido = (p) => ehObjeto(p) && Object.keys(p).length === ('mantem' in p ? 3 : 2) && TIPOS_PONTO.includes(p.tipo) &&
    typeof p.texto === 'string' && p.texto.length >= 1 && p.texto.length <= MAX_CHARS_PONTO && mantemValido(p);
  if (!v.pontos.every(pontoValido)) return indisponivel('ponto fora do schema (tipo bloqueante|nit, texto 1..' + MAX_CHARS_PONTO + ')');
  const pontos = v.pontos.map((p, i) => Object.assign({ n: i + 1, tipo: p.tipo, texto: p.texto }, 'mantem' in p ? { mantem: p.mantem } : {}));
  const bloqueantes = pontos.filter((p) => p.tipo === 'bloqueante').length;

  const motivos = v.motivos.slice();
  if (v.aprovado === true) {
    if (bloqueantes) return indisponivel('aprovado com ponto bloqueante');
    return { resultado: 'aprovado', motivos, pontos };
  }
  if (!bloqueantes) return indisponivel('recusado sem ponto bloqueante');
  return { resultado: 'recusado', motivos, pontos };
}

// AJPLANO (B): resposta do revisor do PLANO. Mesmo envelope e mesmas regras; schema { veredito, motivos } com
// veredito em VEREDITOS_PLANO. O único 'aprova' sai de veredito === 'aprova'.
const CAMPOS_PLANO = ['veredito', 'motivos'];
const VEREDITOS_PLANO = ['aprova', 'reprova', 'fora_do_plano_mestre'];
function interpretarRespostaPlano(resposta) {
  const env = lerEnvelope(resposta);
  if (env.erro) return env.erro;
  const v = env.v;
  const chaves = Object.keys(v);
  if (chaves.length !== CAMPOS_PLANO.length || !CAMPOS_PLANO.every((c) => chaves.includes(c))) {
    return indisponivel('campos fora do schema: ' + chaves.slice(0, 5).join(',').slice(0, 100));
  }
  if (typeof v.veredito !== 'string' || !VEREDITOS_PLANO.includes(v.veredito)) return indisponivel('veredito fora da lista');
  const em = erroMotivos(v);
  if (em) return em;
  return { resultado: v.veredito, motivos: v.motivos.slice() };
}

module.exports = { interpretarResposta, interpretarRespostaPlano, VEREDITOS_PLANO, FIM_NORMAL, MAX_MOTIVOS, MAX_CHARS_MOTIVO, MAX_PONTOS, MAX_CHARS_PONTO };
