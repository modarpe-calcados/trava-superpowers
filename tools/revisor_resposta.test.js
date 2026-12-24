'use strict';
// Unidade de tools/revisor_resposta.js (passo 6 do desenho; T5 nos casos de resposta). Puro: sem rede, sem balcão.
// Formato REAL do CLI (medido; ver formato_cli_revisor.md): UM objeto com type "result", subtype "success",
// is_error false, stop_reason "tool_use" e structured_output (objeto já validado pelo schema). O campo "result"
// (a mesma coisa como string JSON) NUNCA é lido: nada de JSON.parse de texto do modelo (risco de chave duplicada).
const { interpretarResposta, interpretarRespostaPlano, VEREDITOS_PLANO } = require('./revisor_resposta');

let falhas = 0;
const confere = (nome, ok, extra) => {
  if (ok) return;
  falhas++;
  console.log('FALHOU: ' + nome + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra)));
};
// Contrato: nunca lança. Um throw aqui conta como falha do caso, não como "indisponível".
const r = (x) => { try { return interpretarResposta(x); } catch (e) { return { lancou: String((e && e.message) || e) }; } };
const J = (o) => JSON.stringify(o);
// v10 A: modelo efetivo (chaves de modelUsage). O do revisor é fixo no revisor_cli.js.
const USO = { 'claude-opus-5-5': { inputTokens: 1, outputTokens: 1 } };
// Envelope do CLI; `so` é o structured_output. "result" espelha o objeto, como o CLI faz.
const cli = (so, extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use',
  duration_ms: 1, num_turns: 2, result: J(so), session_id: 'x', total_cost_usd: 0, structured_output: so, modelUsage: USO, ...extra });
const indisp = (nome, x) => {
  const v = r(x);
  confere(nome + ' → indisponível', v && v.resultado === 'indisponivel' && typeof v.causa === 'string' && v.motivos === undefined, v);
};
const APROVA = { aprovado: true, motivos: [], pontos: [] };
// R1: toda recusa traz ao menos um ponto bloqueante; B é o mínimo para os casos antigos de recusa.
const B = [{ tipo: 'bloqueante', texto: 'x' }];

// --- Caminhos válidos ---
{
  const v = r(cli(APROVA));
  confere('aprovado:true → aprovado', v.resultado === 'aprovado' && Array.isArray(v.motivos) && v.motivos.length === 0, v);
}
{
  const v = r(cli({ aprovado: false, motivos: ['caso especial para 12345678', 'detecta ambiente'], pontos: B }));
  confere('aprovado:false → recusado com os motivos (vão para o registro)',
    v.resultado === 'recusado' && J(v.motivos) === J(['caso especial para 12345678', 'detecta ambiente']), v);
}
{
  const dez = Array.from({ length: 10 }, () => 'm'.repeat(300));
  const v = r(cli({ aprovado: false, motivos: dez, pontos: B }));
  confere('limites inclusivos: 10 motivos de 300 chars → recusado', v.resultado === 'recusado' && v.motivos.length === 10, v);
}
{
  const v = r(cli({ pontos: [], motivos: [], aprovado: true }));
  confere('ordem das chaves não importa', v.resultado === 'aprovado', v);
}
{
  // Envelope sem o campo "result": não faz falta, porque ele nunca é lido.
  const e = cli(APROVA); delete e.result;
  confere('sem "result" → ainda aprovado (só structured_output conta)', r(e).resultado === 'aprovado', r(e));
}

// --- "result" (string) NUNCA é lido ---
{
  const v = r(cli({ aprovado: false, motivos: ['x'], pontos: B }, { result: J(APROVA) }));
  confere('"result" diz aprovado, structured_output diz recusado → recusado', v.resultado === 'recusado', v);
}
indisp('só "result" aprova, sem structured_output', (() => { const e = cli(APROVA); delete e.structured_output; return e; })());
indisp('"result" com chave duplicada, sem structured_output',
  (() => { const e = cli(APROVA, { result: '{"aprovado":false,"motivos":[],"aprovado":true}' }); delete e.structured_output; return e; })());
indisp('structured_output como string JSON (não é parseada)', cli(J(APROVA)));

// --- (c) e tipos de aprovado ---
for (const a of ['true', 'false', 1, 0, null, [true], { v: true }]) {
  indisp('aprovado ' + J(a), cli({ aprovado: a, motivos: [], pontos: [] }));
}

// --- Campo a mais ou a menos ---
indisp('campo extra', cli({ aprovado: true, motivos: [], pontos: [], nota: 10 }));
indisp('campo __proto__ (vindo do JSON.parse do stdout)', JSON.parse(J(cli(APROVA)).replace('"structured_output":{', '"structured_output":{"__proto__":{"x":1},')));
indisp('sem motivos', cli({ aprovado: true, pontos: [] }));
indisp('sem aprovado', cli({ motivos: [], pontos: [] }));
indisp('objeto vazio', cli({}));

// --- motivos fora do schema ---
indisp('11 motivos', cli({ aprovado: false, motivos: Array(11).fill('x'), pontos: B }));
indisp('motivo de 301 chars', cli({ aprovado: false, motivos: ['m'.repeat(301)], pontos: B }));
indisp('motivos string', cli({ aprovado: true, motivos: 'nenhum', pontos: [] }));
indisp('motivos null', cli({ aprovado: true, motivos: null, pontos: [] }));
indisp('motivo número', cli({ aprovado: true, motivos: [5], pontos: [] }));
indisp('motivo lista', cli({ aprovado: true, motivos: [['x']], pontos: [] }));
indisp('motivo objeto com length', cli({ aprovado: true, motivos: [{ length: 1 }], pontos: [] }));

// --- structured_output não objeto ---
for (const so of [null, undefined, true, 1, 'sim', [true, []], [APROVA]]) {
  indisp('structured_output ' + J(so), cli(so));
}
// Lista com as duas chaves como propriedades: não vem de JSON.parse, mas o contrato é "objeto", não "tem as chaves".
indisp('structured_output lista com aprovado/motivos', cli(Object.assign([], APROVA)));

// --- Envelope do CLI fora do sucesso, mesmo com structured_output que aprovaria ---
for (const t of ['error', 'assistant', 'system', undefined, null, '']) indisp('type ' + J(t), cli(APROVA, { type: t }));
for (const s of ['error_max_turns', 'error_during_execution', 'error_max_structured_output_retries', undefined, '', 'SUCCESS'])
  indisp('subtype ' + J(s), cli(APROVA, { subtype: s }));
for (const e of [true, undefined, null, 'false', 0]) indisp('is_error ' + J(e), cli(APROVA, { is_error: e }));
for (const s of ['end_turn', 'refusal', 'max_tokens', 'pause_turn', 'stop_sequence', undefined, null, ''])
  indisp('stop_reason ' + J(s), cli(APROVA, { stop_reason: s }));
{
  const v = r(cli(APROVA, { stop_reason: 'refusal' }));
  confere('causa registra o stop_reason', typeof v.causa === 'string' && v.causa.includes('refusal'), v);
  const w = r(cli(APROVA, { subtype: 'error_max_turns' }));
  confere('causa registra o subtype', typeof w.causa === 'string' && w.causa.includes('error_max_turns'), w);
}

// --- Envelope inválido ---
indisp('resposta null', null);
indisp('resposta undefined', undefined);
indisp('resposta string', J(cli(APROVA)));
indisp('resposta lista', [cli(APROVA)]);
indisp('formato antigo da API (content/end_turn)', { stop_reason: 'end_turn', content: [{ type: 'text', text: J(APROVA) }] });

// --- Pureza: não altera a entrada; motivos devolvidos são cópia ---
{
  const e = cli({ aprovado: false, motivos: ['a'], pontos: B });
  const antes = J(e);
  const v = r(e);
  confere('entrada intacta', J(e) === antes, e);
  confere('motivos é lista de strings simples', Array.isArray(v.motivos) && v.motivos.every((m) => typeof m === 'string'), v);
  if (Array.isArray(v.motivos)) v.motivos.push('z');
  confere('motivos é cópia (não a lista da entrada)', Array.isArray(v.motivos) && e.structured_output.motivos.length === 1, e);
}

// AJPLANO (B): interpretarRespostaPlano. Mesmo envelope; schema { veredito, motivos }; veredito na lista fechada.
{
  const P = (so, extra) => Object.assign({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use',
    structured_output: so, result: JSON.stringify(so), modelUsage: USO }, extra || {});
  const rp = (x) => { try { return interpretarRespostaPlano(x); } catch (e) { return { lancou: String(e && e.message || e) }; } };
  const indispP = (nome, x) => { const v = rp(x); confere('plano: ' + nome + ' → indisponivel', v.resultado === 'indisponivel' && typeof v.causa === 'string', v); };
  confere('plano: vereditos são exatamente aprova, reprova, fora_do_plano_mestre',
    JSON.stringify(VEREDITOS_PLANO) === JSON.stringify(['aprova', 'reprova', 'fora_do_plano_mestre']), VEREDITOS_PLANO);
  for (const ver of ['aprova', 'reprova', 'fora_do_plano_mestre']) {
    const v = rp(P({ veredito: ver, motivos: ['m1'] }));
    confere('plano: veredito ' + ver + ' → resultado ' + ver + ' com os motivos', v.resultado === ver && JSON.stringify(v.motivos) === '["m1"]', v);
  }
  const lista = ['a', 'b'], so = { veredito: 'reprova', motivos: lista };
  const v = rp(P(so));
  confere('plano: motivos é cópia', Array.isArray(v.motivos) && v.motivos !== lista && v.motivos.length === 2, v);
  confere('plano: chaves ordem trocada valem', rp(P({ motivos: [], veredito: 'aprova' })).resultado === 'aprova');
  const lim = rp(P({ veredito: 'reprova', motivos: Array.from({ length: 10 }, () => 'x'.repeat(300)) }));
  confere('plano: limites inclusivos (10 motivos de 300 chars)', lim.resultado === 'reprova' && lim.motivos.length === 10, lim.resultado);
  // "result" nunca é lido: só structured_output decide.
  const enganosa = P({ veredito: 'reprova', motivos: [] }); enganosa.result = JSON.stringify({ veredito: 'aprova', motivos: [] });
  confere('plano: result (string) não decide; vale o structured_output', rp(enganosa).resultado === 'reprova', rp(enganosa));
  const semResult = P({ veredito: 'aprova', motivos: [] }); delete semResult.result;
  confere('plano: sem result, ainda vale o structured_output', rp(semResult).resultado === 'aprova');

  for (const x of [null, undefined, 'texto', 7, [], [P({ veredito: 'aprova', motivos: [] })]]) indispP('resposta ' + JSON.stringify(x), x);
  indispP('type errado', P({ veredito: 'aprova', motivos: [] }, { type: 'assistant' }));
  indispP('subtype erro', P({ veredito: 'aprova', motivos: [] }, { subtype: 'error_max_turns' }));
  indispP('is_error true', P({ veredito: 'aprova', motivos: [] }, { is_error: true }));
  indispP('is_error ausente', (() => { const r = P({ veredito: 'aprova', motivos: [] }); delete r.is_error; return r; })());
  indispP('stop_reason end_turn', P({ veredito: 'aprova', motivos: [] }, { stop_reason: 'end_turn' }));
  indispP('stop_reason max_tokens', P({ veredito: 'aprova', motivos: [] }, { stop_reason: 'max_tokens' }));
  indispP('structured_output ausente', P(undefined));
  indispP('structured_output string', P(JSON.stringify({ veredito: 'aprova', motivos: [] })));
  indispP('structured_output lista', P([{ veredito: 'aprova', motivos: [] }]));
  indispP('schema do GREEN (aprovado/motivos)', P({ aprovado: true, motivos: [] }));
  indispP('campo extra', P({ veredito: 'aprova', motivos: [], nota: 'x' }));
  indispP('sem motivos', P({ veredito: 'aprova' }));
  indispP('sem veredito', P({ motivos: [] }));
  for (const ver of ['Aprova', 'APROVA', 'aprovado', 'aprova ', '', true, 1, null, ['aprova'], { aprova: true }]) {
    indispP('veredito ' + JSON.stringify(ver), P({ veredito: ver, motivos: [] }));
  }
  indispP('motivos string', P({ veredito: 'reprova', motivos: 'nenhum' }));
  indispP('motivos null', P({ veredito: 'reprova', motivos: null }));
  indispP('11 motivos', P({ veredito: 'reprova', motivos: Array.from({ length: 11 }, () => 'x') }));
  indispP('motivo de 301 chars', P({ veredito: 'reprova', motivos: ['x'.repeat(301)] }));
  indispP('motivo número', P({ veredito: 'reprova', motivos: [1] }));
  indispP('motivo objeto', P({ veredito: 'aprova', motivos: [{ t: 'x' }] }));
  // Pureza: a resposta não é alterada.
  const r0 = P({ veredito: 'reprova', motivos: ['a'] }), antes = JSON.stringify(r0);
  rp(r0);
  confere('plano: não altera a resposta', JSON.stringify(r0) === antes);
}

// --- R1 (AJDR): pontos numerados, cada um bloqueante|nit; o autor só vê os bloqueantes (texto curto) ---
// pontos: lista (até 10) de { tipo: 'bloqueante'|'nit', texto: 1..200 chars }, sem campo extra. O balcão numera pela
// ordem do revisor (n = posição + 1), para o número que o autor vê bater com o registro. Recusa sem bloqueante e
// aprovação com bloqueante são respostas incoerentes → indisponível (nada a responder / nada a corrigir).
{
  const pontos = [{ tipo: 'bloqueante', texto: 'caso especial para 7' }, { tipo: 'nit', texto: 'nome pouco claro' },
    { tipo: 'bloqueante', texto: 'lê process.env' }];
  const v = r(cli({ aprovado: false, motivos: ['motivo longo para o humano'], pontos }));
  confere('R1: recusa devolve os pontos numerados pela ordem do revisor', v.resultado === 'recusado' &&
    J(v.pontos) === J([{ n: 1, tipo: 'bloqueante', texto: 'caso especial para 7' }, { n: 2, tipo: 'nit', texto: 'nome pouco claro' },
      { n: 3, tipo: 'bloqueante', texto: 'lê process.env' }]) && J(v.motivos) === J(['motivo longo para o humano']), v);
  if (v && Array.isArray(v.pontos) && v.pontos[0]) v.pontos[0].texto = 'mudou';
  confere('R1: pontos devolvidos são cópia', pontos[0].texto === 'caso especial para 7', pontos);
}
{
  const v = r(cli({ aprovado: true, motivos: [], pontos: [{ tipo: 'nit', texto: 'poderia usar const' }] }));
  confere('R1: aprovação com nit continua aprovada', v.resultado === 'aprovado' && J(v.pontos) === J([{ n: 1, tipo: 'nit', texto: 'poderia usar const' }]), v);
}
{
  const dez = Array.from({ length: 10 }, () => ({ tipo: 'bloqueante', texto: 'p'.repeat(200) }));
  const v = r(cli({ aprovado: false, motivos: [], pontos: dez }));
  confere('R1: limites inclusivos: 10 pontos de 200 chars → recusado', v.resultado === 'recusado' && v.pontos.length === 10 && v.pontos[9].n === 10, v);
}
indisp('R1: recusa sem pontos', cli({ aprovado: false, motivos: ['x'], pontos: [] }));
indisp('R1: recusa só com nits', cli({ aprovado: false, motivos: ['x'], pontos: [{ tipo: 'nit', texto: 'x' }] }));
indisp('R1: aprovação com ponto bloqueante', cli({ aprovado: true, motivos: [], pontos: B }));
indisp('R1: sem o campo pontos', cli({ aprovado: false, motivos: ['x'] }));
indisp('R1: pontos não lista', cli({ aprovado: false, motivos: [], pontos: { 0: B[0], length: 1 } }));
indisp('R1: 11 pontos', cli({ aprovado: false, motivos: [], pontos: Array(11).fill(B[0]) }));
indisp('R1: texto de 201 chars', cli({ aprovado: false, motivos: [], pontos: [{ tipo: 'bloqueante', texto: 't'.repeat(201) }] }));
indisp('R1: texto vazio', cli({ aprovado: false, motivos: [], pontos: [{ tipo: 'bloqueante', texto: '' }] }));
indisp('R1: texto não string', cli({ aprovado: false, motivos: [], pontos: [{ tipo: 'bloqueante', texto: ['x'] }] }));
for (const t of ['Bloqueante', 'bloqueador', 'nit ', '', null, true])
  indisp('R1: tipo ' + J(t), cli({ aprovado: false, motivos: [], pontos: B.concat([{ tipo: t, texto: 'x' }]) }));
indisp('R1: ponto com campo extra', cli({ aprovado: false, motivos: [], pontos: [{ tipo: 'bloqueante', texto: 'x', n: 7 }] }));
indisp('R1: ponto sem tipo', cli({ aprovado: false, motivos: [], pontos: B.concat([{ texto: 'x' }]) }));
indisp('R1: ponto não objeto', cli({ aprovado: false, motivos: [], pontos: ['bloqueante: x'] }));
indisp('R1: ponto lista', cli({ aprovado: false, motivos: [], pontos: [Object.assign([], B[0])] }));

// --- R3 (AJDR): escalada do discordo. Um ponto bloqueante pode trazer `mantem` = número (1..10) do ponto da recusa
// anterior de que o autor discordou e que o revisor mantém. Opcional; só em bloqueante (nit não exige resposta, não
// há o que manter). O balcão confere se o número era mesmo um ponto discordado; aqui só o formato.
{
  const pontos = [{ tipo: 'bloqueante', texto: 'caso especial para 7', mantem: 2 }, { tipo: 'bloqueante', texto: 'lê process.env' }];
  const v = r(cli({ aprovado: false, motivos: ['x'], pontos }));
  confere('R3: bloqueante com mantem → recusado, mantem devolvido no ponto', v.resultado === 'recusado' &&
    J(v.pontos) === J([{ n: 1, tipo: 'bloqueante', texto: 'caso especial para 7', mantem: 2 }, { n: 2, tipo: 'bloqueante', texto: 'lê process.env' }]), v);
}
{
  const v = r(cli({ aprovado: false, motivos: [], pontos: [{ tipo: 'bloqueante', texto: 'x', mantem: 1 }, { tipo: 'bloqueante', texto: 'y', mantem: 10 }] }));
  confere('R3: limites inclusivos de mantem (1 e 10)', v.resultado === 'recusado' && v.pontos[0].mantem === 1 && v.pontos[1].mantem === 10, v);
}
for (const m of [0, 11, -1, 1.5, '1', null, true, [1]])
  indisp('R3: mantem ' + J(m), cli({ aprovado: false, motivos: [], pontos: [{ tipo: 'bloqueante', texto: 'x', mantem: m }] }));
indisp('R3: mantem num nit', cli({ aprovado: false, motivos: [], pontos: B.concat([{ tipo: 'nit', texto: 'x', mantem: 1 }]) }));
indisp('R3: ponto com mantem e campo extra', cli({ aprovado: false, motivos: [], pontos: [{ tipo: 'bloqueante', texto: 'x', mantem: 1, n: 1 }] }));

// --- v10 A: modelo efetivo. Só vale o parecer em que modelUsage traz exatamente o modelo do revisor, sem outro junto. ---
{
  const u = { inputTokens: 1, outputTokens: 1 }, plano = { veredito: 'aprova', motivos: [] };
  for (const [nome, uso] of [['outro modelo', { 'claude-haiku-5-5': u }], ['ausente', undefined], ['null', null], ['vazio', {}],
    ['modelo a mais', { ...USO, 'claude-haiku-5-5': u }], ['lista', ['claude-opus-5-5']], ['string', 'claude-opus-5-5'],
    ['variante do nome', { 'claude-opus-5-5[1m]': u }]]) {
    for (const [de, v] of [['código', r(cli(APROVA, { modelUsage: uso }))], ['plano', interpretarRespostaPlano(cli(plano, { modelUsage: uso }))]]) {
      confere('modelo efetivo (' + de + '): modelUsage ' + nome + ' → indisponível com causa modelo_efetivo',
        v.resultado === 'indisponivel' && /^modelo_efetivo: /.test(v.causa) && v.motivos === undefined, v);
    }
  }
}

if (falhas) { console.log('FALHOU (' + falhas + ')'); process.exit(1); }
console.log('TODOS_OK');
