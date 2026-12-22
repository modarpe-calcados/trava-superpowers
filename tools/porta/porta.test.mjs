// porta.test.mjs - porta do balcão (PreToolUse das ferramentas do balcão), tabela REGRAS de porta.mjs:
// cada ferramenta exige as Skills do Superpowers da sua etapa, invocadas na sessão (resultado sem erro) antes da
// chamada. Vale para o principal (transcript_path) e para o ajudante (transcript do próprio ajudante).
// Não há mais registro de despacho nem exigência de ser subagente.
// Uso: node --test tools/porta/porta.test.mjs   (PORTA_DIR troca a pasta dos ganchos, para sabotagem)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { tmpd } from './tmp_teste.mjs'
import { raizGerenciada, gravaRoot, skillMd, baseGerenciada, baseSkill } from './gerenciada_teste.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const HOOK = path.join(process.env.PORTA_DIR || AQUI, 'porta.mjs')
const SESSAO = '1b328f58-ba94-4b17-b5f2-ccaf16679716'
const AGENTE = 'a75ba35730e33605f'
const SKILL = 'superpowers:test-driven-development'
const RED = 'mcp__balcao__registrar_red'
const GREEN = 'mcp__balcao__registrar_green'
const COBERTURA = 'mcp__balcao__registrar_cobertura'

// linhas do principal (isSidechain false) ou do ajudante (isSidechain true, agentId)
const dono = ag => ag ? { isSidechain: true, agentId: ag } : { isSidechain: false }
const usoSkill = (id, skill = SKILL, ag, mid = 'm' + id) => ({ type: 'assistant', ...dono(ag), uuid: 'u' + id,
  message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Skill', input: { skill } }] } })
const resultado = (id, ag, erro = false) => ({ type: 'user', ...dono(ag), uuid: 'r' + id,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: erro, content: erro ? '<tool_use_error>x</tool_use_error>' : 'Launching skill' }] },
  toolUseResult: { success: !erro } })
const usoRegistrar = (id, ag, mid = 'mreg') => ({ type: 'assistant', ...dono(ag), uuid: 'u' + id,
  message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id, name: RED, input: {} }] } })
// SKILLS TODAS: o principal só registra RED/GREEN/COBERTURA com TDD E a skill de executar o plano
// (executing-plans OU subagent-driven-development). comPlano põe executing-plans (com resultado OK) antes das linhas,
// para que nos testes antigos do principal a única coisa em jogo continue sendo a Skill TDD.
const EXEC = 'superpowers:executing-plans'
const SDD = 'superpowers:subagent-driven-development'
const comPlano = (linhas = [], ag) => [usoSkill('toolu_P0', EXEC, ag), resultado('toolu_P0', ag), ...linhas]

// grava o transcript do principal e, se pedido, o do ajudante; devolve o transcript_path do principal
function cenario(principal = [], ajudante = null) {
  const dir = tmpd('porta-')
  const tp = path.join(dir, SESSAO + '.jsonl')
  fs.writeFileSync(tp, principal.map(l => JSON.stringify(l)).join('\n') + '\n')
  if (ajudante) {
    const sub = path.join(dir, SESSAO, 'subagents'); fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(sub, `agent-${AGENTE}.jsonl`), ajudante.map(l => JSON.stringify(l)).join('\n') + '\n')
  }
  return tp
}
const entrada = (tp, extra = {}) => ({ session_id: SESSAO, transcript_path: tp, hook_event_name: 'PreToolUse', tool_name: RED,
  tool_input: {}, tool_use_id: 'toolu_REG', ...extra })
function roda(ent, args = []) {
  const r = spawnSync(process.execPath, [HOOK, ...args], { input: typeof ent === 'string' ? ent : JSON.stringify(ent), encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PORTA_DESPACHOS: '/nao/existe/despachos' } })
  return { rc: r.status, err: r.stderr || '' }
}

test('principal que invocou a Skill TDD registra RED (sem precisar ser ajudante)', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1'), resultado('toolu_S1')]))
  const r = roda(entrada(tp))
  assert.equal(r.rc, 0, r.err)
})

test('principal que invocou a Skill TDD registra GREEN', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1'), resultado('toolu_S1')]))
  assert.equal(roda(entrada(tp, { tool_name: GREEN })).rc, 0)
})

// PORTA COBERTURA: registrar_cobertura (teste para comportamento que já existe) segue a mesma regra do RED.
test('principal sem a Skill TDD é negado ao registrar COBERTURA', () => {
  const tp = cenario(comPlano([{ type: 'user', isSidechain: false, message: { role: 'user', content: 'faça a cobertura' } }]))
  const r = roda(entrada(tp, { tool_name: COBERTURA }))
  assert.equal(r.rc, 2, 'registrar_cobertura passou sem a Skill TDD: ' + r.err); assert.match(r.err, /test-driven-development/)
})

test('principal que invocou a Skill TDD registra COBERTURA', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1'), resultado('toolu_S1')]))
  const r = roda(entrada(tp, { tool_name: COBERTURA }))
  assert.equal(r.rc, 0, r.err)
})

test('principal sem a Skill TDD é negado', () => {
  const tp = cenario(comPlano([{ type: 'user', isSidechain: false, message: { role: 'user', content: 'faça o RED' } }]))
  const r = roda(entrada(tp))
  assert.equal(r.rc, 2); assert.match(r.err, /test-driven-development/)
})

test('ajudante que invocou a Skill TDD registra, sem registro de despacho', () => {
  const tp = cenario([], [usoSkill('toolu_S1', SKILL, AGENTE), resultado('toolu_S1', AGENTE)])
  const r = roda(entrada(tp, { agent_id: AGENTE }))
  assert.equal(r.rc, 0, r.err)
})

test('ajudante sem a Skill é negado, mesmo que o principal a tenha invocado', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1')], [usoRegistrar('toolu_X', AGENTE)])
  const r = roda(entrada(tp, { agent_id: AGENTE }))
  assert.equal(r.rc, 2); assert.match(r.err, /test-driven-development/)
})

// SKILL AJUDANTE (d) (19/12): ajudante de WORKFLOW grava em <sessão>/subagents/workflows/<wf>/agent-<id>.jsonl.
// Procura no 1º nível e nos workflows; vale UM acerto só (dois = nega).
const arqWorkflow = (tp, wf, ag = AGENTE) => path.join(path.dirname(tp), SESSAO, 'subagents', 'workflows', wf, `agent-${ag}.jsonl`)
const gravaLinhas = (f, linhas) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, linhas.map(l => JSON.stringify(l)).join('\n') + '\n') }

test('SKILL AJUDANTE (d): ajudante de workflow que invocou a Skill TDD registra', () => {
  const tp = cenario([])
  gravaLinhas(arqWorkflow(tp, 'wf_a1b2'), [usoSkill('toolu_S1', SKILL, AGENTE), resultado('toolu_S1', AGENTE)])
  const r = roda(entrada(tp, { agent_id: AGENTE }))
  assert.equal(r.rc, 0, r.err)
})

test('SKILL AJUDANTE (d): o mesmo ajudante no 1º nível e num workflow, ou em dois workflows, é negado', () => {
  const tp = cenario([], [usoSkill('toolu_S1', SKILL, AGENTE), resultado('toolu_S1', AGENTE)])
  gravaLinhas(arqWorkflow(tp, 'wf_c3'), [usoSkill('toolu_S2', SKILL, AGENTE), resultado('toolu_S2', AGENTE)])
  let r = roda(entrada(tp, { agent_id: AGENTE }))
  assert.equal(r.rc, 2); assert.match(r.err, /mais de um/)
  const tp2 = cenario([])
  for (const w of ['wf_d4', 'wf_e5']) gravaLinhas(arqWorkflow(tp2, w), [usoSkill('toolu_S1', SKILL, AGENTE), resultado('toolu_S1', AGENTE)])
  r = roda(entrada(tp2, { agent_id: AGENTE }))
  assert.equal(r.rc, 2); assert.match(r.err, /mais de um/)
})

test('principal não aproveita a Skill invocada só pelo ajudante', () => {
  const tp = cenario(comPlano([{ type: 'user', isSidechain: false, message: { role: 'user', content: 'x' } }]), [usoSkill('toolu_S1', SKILL, AGENTE), resultado('toolu_S1', AGENTE)])
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('Skill de outro nome não conta', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1', 'superpowers:brainstorming'), resultado('toolu_S1')]))
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('Skill com resultado de erro não conta', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1'), resultado('toolu_S1', undefined, true)]))
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('Skill sem resultado não conta', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1')]))
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('Skill e registro na mesma resposta (message.id) é negado', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1', SKILL, undefined, 'mreg'), resultado('toolu_S1'), usoRegistrar('toolu_REG', undefined, 'mreg')]))
  const r = roda(entrada(tp))
  assert.equal(r.rc, 2); assert.match(r.err, /mesma resposta/)
})

test('menção à Skill em texto não conta', () => {
  const tp = cenario(comPlano([{ type: 'assistant', isSidechain: false, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: SKILL }] } }]))
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('ferramentas do balcão fora da tabela passam sem conferência (principal e ajudante)', () => {
  const tp = cenario([])
  for (const t of ['consultar', 'estado', 'estado_pr', 'pedir_decisao', 'avisar_coordenador'].map(n => 'mcp__balcao__' + n).concat('Read')) {
    assert.equal(roda(entrada(tp, { tool_name: t })).rc, 0, t)
    assert.equal(roda(entrada(tp, { tool_name: t, agent_id: AGENTE })).rc, 0, t + ' (ajudante)')
  }
})

test('agent_id com caminho (travessia) é negado', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1'), resultado('toolu_S1')]))
  assert.equal(roda(entrada(tp, { agent_id: '../../x' })).rc, 2)
})

test('transcript_path relativo ou de outra sessão é negado', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1'), resultado('toolu_S1')]))
  assert.equal(roda(entrada(tp, { transcript_path: 'x/' + SESSAO + '.jsonl' })).rc, 2)
  assert.equal(roda(entrada(tp, { session_id: 'outra-sessao' })).rc, 2)
})

test('entrada que não é JSON, ou sem tool_name, é negada', () => {
  assert.equal(roda('isto não é json').rc, 2)
  assert.equal(roda({ session_id: SESSAO }).rc, 2)
})

test('transcript ilegível é negado', () => {
  assert.equal(roda(entrada('/nao/existe/' + SESSAO + '.jsonl')).rc, 2)
})

test('linha truncada no fim do transcript não derruba a decisão certa', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1'), resultado('toolu_S1')]))
  fs.appendFileSync(tp, '{"type":"assistant","mess')
  assert.equal(roda(entrada(tp)).rc, 0)
})

// Nome CURTO da Skill (Superpowers como skill gerenciada em /etc/claude-code/.claude/skills, sessão por SSH):
// vale só com a gerenciada de root e hash conferido (ver porta_skill_aceita.test.mjs) E com o Claude Code tendo
// anunciado para esse tool_use o diretório base da gerenciada; a raiz vem por argv.
const CURTO = 'test-driven-development'
// curto com a mensagem de base <base> (sem base: sem a mensagem), nas linhas de <ag> (principal se ausente)
const linhasCurto = (base, ag) => [usoSkill('toolu_S1', CURTO, ag), resultado('toolu_S1', ag), ...(base ? [baseSkill('toolu_S1', base, dono(ag))] : [])]
const comCurto = base => cenario(comPlano(linhasCurto(base))) // principal: com a skill do plano (SKILLS TODAS)

test('nome curto da Skill gerenciada (root, hash certo, base gerenciada) registra RED e GREEN', () => {
  const r = raizGerenciada([CURTO]); const g = ['--raiz-gerenciada', r]
  assert.equal(roda(entrada(comCurto(baseGerenciada(r, CURTO))), g).rc, 0)
  assert.equal(roda(entrada(comCurto(baseGerenciada(r, CURTO)), { tool_name: GREEN }), g).rc, 0)
  // ajudante: a Skill e a base no transcript do próprio ajudante
  assert.equal(roda(entrada(cenario([], linhasCurto(baseGerenciada(r, CURTO), AGENTE)), { agent_id: AGENTE }), g).rc, 0)
})

test('nome curto sem skill gerenciada, com hash diferente ou outro nome curto é negado', () => {
  const vazia = tmpd('gerenciada-vazia-')
  assert.equal(roda(entrada(comCurto(baseGerenciada(vazia, CURTO))), ['--raiz-gerenciada', vazia]).rc, 2)
  const r = raizGerenciada([CURTO]); gravaRoot(skillMd(r, CURTO), 'trocado\n')
  assert.equal(roda(entrada(comCurto(baseGerenciada(r, CURTO))), ['--raiz-gerenciada', r]).rc, 2)
  const outra = raizGerenciada([CURTO, 'brainstorming'])
  assert.equal(roda(entrada(cenario(comPlano([usoSkill('toolu_S1', 'brainstorming'), resultado('toolu_S1'), baseSkill('toolu_S1', baseGerenciada(outra, 'brainstorming'), dono())]))), ['--raiz-gerenciada', outra]).rc, 2)
})

test('nome curto: sem mensagem de base, com base pessoal, de projeto ou de outro tool_use é negado', () => {
  const r = raizGerenciada([CURTO]); const g = ['--raiz-gerenciada', r]
  assert.equal(roda(entrada(comCurto(baseGerenciada(r, CURTO))), g).rc, 0) // controle
  assert.equal(roda(entrada(comCurto()), g).rc, 2)
  assert.equal(roda(entrada(comCurto('/root/.claude/skills/' + CURTO)), g).rc, 2)
  assert.equal(roda(entrada(comCurto('/srv/projeto/.claude/skills/' + CURTO)), g).rc, 2)
  assert.equal(roda(entrada(cenario(comPlano([...linhasCurto(), baseSkill('toolu_OUTRO', baseGerenciada(r, CURTO), dono())]))), g).rc, 2)
  // a base gravada nas linhas do principal não vale para a Skill do ajudante
  assert.equal(roda(entrada(cenario([baseSkill('toolu_S1', baseGerenciada(r, CURTO), dono())], linhasCurto(undefined, AGENTE)), { agent_id: AGENTE }), g).rc, 2)
})

test('prefixado continua passando com qualquer raiz, até inválida', () => {
  const tp = cenario(comPlano([usoSkill('toolu_S1'), resultado('toolu_S1')]))
  assert.equal(roda(entrada(tp), ['--raiz-gerenciada', tmpd('gerenciada-vazia-')]).rc, 0)
  assert.equal(roda(entrada(tp), ['--raiz-gerenciada', 'relativa']).rc, 0)
})

// TRANSCRIPT GRANDE (19/12): a porta lê o transcript em streaming, sem teto. Acima de ~512 MB o readFileSync em
// texto estourava (ERR_STRING_TOO_LONG = "ilegível" para sempre); aqui o enchimento é de 65 MB (o caso de 512 MB foi
// conferido à parte, no transcript real): a Skill depois do enchimento conta, e "Skill e registro na mesma resposta"
// continua achando o tool_use do próprio registro depois do enchimento.
test('TRANSCRIPT GRANDE: Skill depois de 65 MB de conversa conta; mesma resposta continua recusada', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'porta-grande-'))
  try {
    const corpo = 'conteúdo lido ' + 'ação€'.repeat(10900)
    const bloco = JSON.stringify({ type: 'assistant', isSidechain: false, message: { id: 'mf', role: 'assistant', content: [{ type: 'tool_use', id: 'tf', name: 'Read', input: {} }] } }) + '\n' +
      JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tf', content: corpo }] } }) + '\n'
    // <d>/<n>/<SESSAO>.jsonl = ~65 MB de enchimento + <depois>
    const grande = (n, depois) => {
      const tp = path.join(d, n, SESSAO + '.jsonl'); fs.mkdirSync(path.dirname(tp))
      const fd = fs.openSync(tp, 'w')
      try { let b = 0; while (b < 65 * 1024 * 1024) b += fs.writeSync(fd, bloco); fs.writeSync(fd, depois.map(l => JSON.stringify(l) + '\n').join('')) } finally { fs.closeSync(fd) }
      return tp
    }
    let r = roda(entrada(grande('a', comPlano([usoSkill('toolu_S9'), resultado('toolu_S9')]))))
    assert.equal(r.rc, 0, r.err)
    r = roda(entrada(grande('b', comPlano([usoSkill('toolu_S8', undefined, undefined, 'mX'), resultado('toolu_S8'), usoRegistrar('toolu_REG', undefined, 'mX')]))))
    assert.ok(r.rc === 2 && /mesma resposta/.test(r.err), 'Skill e registro na mesma resposta (depois do enchimento) devia recusar: ' + r.err)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

// SKILLS TODAS (T1): registrar_red/green/cobertura. Principal: TDD E (executing-plans OU subagent-driven-development).
// Ajudante: só TDD (o plano é do principal).
test('SKILLS TODAS principal só com TDD é negado em RED, GREEN e COBERTURA; a recusa cita as skills do plano', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1')])
  for (const t of [RED, GREEN, COBERTURA]) {
    const r = roda(entrada(tp, { tool_name: t }))
    assert.equal(r.rc, 2, t + ' passou sem a skill do plano: ' + r.err)
    assert.match(r.err, /superpowers:executing-plans/); assert.match(r.err, /superpowers:subagent-driven-development/)
    assert.doesNotMatch(r.err, /test-driven-development/, 'TDD foi invocada; não pode aparecer como falta: ' + r.err)
  }
})

test('SKILLS TODAS principal sem skill nenhuma: a recusa cita TDD e as skills do plano', () => {
  const r = roda(entrada(cenario([])))
  assert.equal(r.rc, 2)
  assert.match(r.err, /superpowers:test-driven-development/); assert.match(r.err, /superpowers:executing-plans/)
})

test('SKILLS TODAS principal com TDD e executing-plans registra RED, GREEN e COBERTURA', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1'), usoSkill('toolu_P1', EXEC), resultado('toolu_P1')])
  for (const t of [RED, GREEN, COBERTURA]) { const r = roda(entrada(tp, { tool_name: t })); assert.equal(r.rc, 0, t + ': ' + r.err) }
})

test('SKILLS TODAS principal com TDD e subagent-driven-development registra RED', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1'), usoSkill('toolu_P1', SDD), resultado('toolu_P1')])
  const r = roda(entrada(tp)); assert.equal(r.rc, 0, r.err)
})

test('SKILLS TODAS principal com só a skill do plano é negado e a recusa cita só a TDD', () => {
  const r = roda(entrada(cenario(comPlano())))
  assert.equal(r.rc, 2); assert.match(r.err, /superpowers:test-driven-development/)
  assert.doesNotMatch(r.err, /executing-plans/, 'executing-plans foi invocada; não pode aparecer como falta: ' + r.err)
})

test('SKILLS TODAS skill do plano na mesma resposta do registro é negado (TDD em resposta anterior)', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1'), usoSkill('toolu_P1', EXEC, undefined, 'mreg'), resultado('toolu_P1'),
    usoRegistrar('toolu_REG', undefined, 'mreg')])
  const r = roda(entrada(tp))
  assert.equal(r.rc, 2, r.err); assert.match(r.err, /mesma resposta/); assert.match(r.err, /executing-plans/)
})

test('SKILLS TODAS skill do plano com resultado de erro não conta', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1'), usoSkill('toolu_P1', EXEC), resultado('toolu_P1', undefined, true)])
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('SKILLS TODAS principal não aproveita a skill do plano invocada só pelo ajudante', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1')], [usoSkill('toolu_P1', EXEC, AGENTE), resultado('toolu_P1', AGENTE)])
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('SKILLS TODAS ajudante registra RED, GREEN e COBERTURA só com TDD, sem skill do plano em lugar nenhum', () => {
  const tp = cenario([], [usoSkill('toolu_S1', SKILL, AGENTE), resultado('toolu_S1', AGENTE)])
  for (const t of [RED, GREEN, COBERTURA]) { const r = roda(entrada(tp, { tool_name: t, agent_id: AGENTE })); assert.equal(r.rc, 0, t + ': ' + r.err) }
})

// SKILLS TODAS (T2-T6): as outras ferramentas com regra. Valem para qualquer quem chama (principal e ajudante).
const BRAIN = 'superpowers:brainstorming'
const WPLANS = 'superpowers:writing-plans'
const WTREES = 'superpowers:using-git-worktrees'
const REVIEW = 'superpowers:requesting-code-review'
const FINISH = 'superpowers:finishing-a-development-branch'
const B = 'mcp__balcao__'
// tool_use de uma ferramenta qualquer do balcão (o "próprio registro" da chamada que a porta confere)
const usoFerr = (id, nome, ag, mid = 'mreg') => ({ type: 'assistant', ...dono(ag), uuid: 'u' + id,
  message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id, name: nome, input: {} }] } })
// skills com resultado OK, uma por resposta (ids toolu_K0, toolu_K1, ...)
const comSkills = (skills, ag) => skills.flatMap((s, i) => [usoSkill('toolu_K' + i, s, ag), resultado('toolu_K' + i, ag)])
// confere uma ferramenta: sem nada nega citando todas; cada skill sozinha nega citando só as outras; todas passam;
// a última na mesma resposta da chamada nega; vale para principal e ajudante
function confereRegra(nome, exigidas) {
  for (const ag of [undefined, AGENTE]) {
    const quem = ag ? ' (ajudante)' : ' (principal)'
    const roda1 = linhas => {
      const tp = ag ? cenario([], linhas) : cenario(linhas)
      return roda(entrada(tp, { tool_name: B + nome, ...(ag ? { agent_id: AGENTE } : {}) }))
    }
    let r = roda1([])
    assert.equal(r.rc, 2, nome + quem + ' passou sem skill nenhuma: ' + r.err)
    for (const s of exigidas) assert.ok(r.err.includes(s), nome + quem + ' sem nada: recusa não cita ' + s + ': ' + r.err)
    if (exigidas.length > 1) for (const s of exigidas) {
      r = roda1(comSkills([s], ag))
      assert.equal(r.rc, 2, nome + quem + ' passou só com ' + s + ': ' + r.err)
      for (const o of exigidas.filter(x => x !== s)) assert.ok(r.err.includes(o), nome + quem + ' só com ' + s + ': recusa não cita ' + o + ': ' + r.err)
      assert.ok(!r.err.includes(s), nome + quem + ': ' + s + ' foi invocada e aparece como falta: ' + r.err)
    }
    r = roda1(comSkills(exigidas, ag))
    assert.equal(r.rc, 0, nome + quem + ' com todas as skills: ' + r.err)
    const ult = exigidas[exigidas.length - 1]
    r = roda1([...comSkills(exigidas.slice(0, -1), ag), usoSkill('toolu_U', ult, ag, 'mreg'), resultado('toolu_U', ag), usoFerr('toolu_REG', B + nome, ag)])
    assert.equal(r.rc, 2, nome + quem + ': ' + ult + ' na mesma resposta da chamada passou: ' + r.err)
    assert.match(r.err, /mesma resposta/); assert.ok(r.err.includes(ult), r.err)
  }
}

test('SKILLS TODAS registrar_plano exige brainstorming E writing-plans (principal e ajudante)', () => {
  confereRegra('registrar_plano', [BRAIN, WPLANS])
})

test('SKILLS TODAS ramo exige using-git-worktrees', () => { confereRegra('ramo', [WTREES]) })

test('SKILLS TODAS juntar exige requesting-code-review', () => { confereRegra('juntar', [REVIEW]) })

test('SKILLS TODAS enviar exige requesting-code-review E finishing-a-development-branch', () => {
  confereRegra('enviar', [REVIEW, FINISH])
})

test('SKILLS TODAS abrir_pr exige finishing-a-development-branch', () => { confereRegra('abrir_pr', [FINISH]) })
test('SKILLS TODAS juntar_principal exige finishing-a-development-branch', () => { confereRegra('juntar_principal', [FINISH]) })

// PUBLICAR (20/12): fora de REGRAS, passa sem exigir skill (trava um comportamento que já existia)
test('SKILLS TODAS publicar não exige skill (fora de REGRAS)', () => {
  for (const ag of [undefined, AGENTE]) {
    const tp = ag ? cenario([], []) : cenario([])
    const r = roda(entrada(tp, { tool_name: B + 'publicar', ...(ag ? { agent_id: AGENTE } : {}) }))
    assert.equal(r.rc, 0, 'publicar ' + (ag ? 'ajudante' : 'principal') + ' foi recusada: ' + r.err)
  }
})

// resultado de uma chamada do balcão: ok, ou a recusa da porta (texto da recusa como conteúdo, is_error true)
const resFerr = (id, ag, recusa = null) => ({ type: 'user', ...dono(ag), uuid: 'r' + id,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: recusa !== null, content: recusa ?? 'ok' }] },
  toolUseResult: recusa ?? 'ok' })

test('SKILLS TODAS recusa → invoca a Skill numa resposta seguinte → a mesma chamada passa (sem estado preso)', () => {
  const regras = [[RED, [SKILL, EXEC], [SKILL]], [GREEN, [SKILL, EXEC], [SKILL]], [COBERTURA, [SKILL, EXEC], [SKILL]],
    ...[['registrar_plano', [BRAIN, WPLANS]], ['ramo', [WTREES]], ['juntar', [REVIEW]], ['enviar', [REVIEW, FINISH]],
      ['abrir_pr', [FINISH]], ['juntar_principal', [FINISH]]].map(([n, e]) => [B + n, e, e])]
  for (const [nome, doPrincipal, doAjudante] of regras) for (const ag of [undefined, AGENTE]) {
    const quem = nome + (ag ? ' (ajudante)' : ' (principal)')
    const grava = linhas => ag ? cenario([], linhas) : cenario(linhas)
    const chama = (tp, id) => roda(entrada(tp, { tool_name: nome, tool_use_id: id, ...(ag ? { agent_id: AGENTE } : {}) }))
    const antes = [usoFerr('toolu_C1', nome, ag, 'mC1')]
    const r1 = chama(grava(antes), 'toolu_C1')
    assert.equal(r1.rc, 2, quem + ': primeira chamada passou sem skill: ' + r1.err)
    const depois = [...antes, resFerr('toolu_C1', ag, r1.err), ...comSkills(ag ? doAjudante : doPrincipal, ag), usoFerr('toolu_C2', nome, ag, 'mC2')]
    const r2 = chama(grava(depois), 'toolu_C2')
    assert.equal(r2.rc, 0, quem + ': depois da recusa e das skills a mesma chamada continua presa: ' + r2.err)
  }
})

test('SKILLS TODAS sessão com plano e RED aceito antes da instalação, sem executing-plans: GREEN nega só pela que falta e passa depois', () => {
  const antes = [usoSkill('toolu_S1'), resultado('toolu_S1'),
    usoFerr('toolu_PL', B + 'registrar_plano', undefined, 'mPL'), resFerr('toolu_PL'),
    usoFerr('toolu_R1', RED, undefined, 'mR1'), resFerr('toolu_R1')]
  let r = roda(entrada(cenario([...antes, usoFerr('toolu_G1', GREEN, undefined, 'mG1')]), { tool_name: GREEN, tool_use_id: 'toolu_G1' }))
  assert.equal(r.rc, 2, 'GREEN passou sem a skill do plano: ' + r.err)
  assert.match(r.err, /superpowers:executing-plans ou superpowers:subagent-driven-development/)
  for (const nao of [SKILL, BRAIN, WPLANS]) assert.ok(!r.err.includes(nao), 'a recusa cita ' + nao + ', que não falta para registrar_green: ' + r.err)
  const depois = [...antes, usoFerr('toolu_G1', GREEN, undefined, 'mG1'), resFerr('toolu_G1', undefined, r.err),
    usoSkill('toolu_E1', EXEC, undefined, 'mE1'), resultado('toolu_E1'), usoFerr('toolu_G2', GREEN, undefined, 'mG2')]
  r = roda(entrada(cenario(depois), { tool_name: GREEN, tool_use_id: 'toolu_G2' }))
  assert.equal(r.rc, 0, 'GREEN depois de invocar executing-plans: ' + r.err)
})

// Revisão (menores 1 e 2): grupo "OU" e o texto da recusa.
test('SKILLS TODAS grupo OU: uma alternativa numa resposta anterior basta, mesmo com a outra (ou a mesma) na resposta do registro', () => {
  for (const naMesma of [SDD, EXEC]) {
    const linhas = [usoSkill('toolu_S1'), resultado('toolu_S1'), usoSkill('toolu_E1', EXEC, undefined, 'mE1'), resultado('toolu_E1'),
      usoSkill('toolu_D1', naMesma, undefined, 'mreg'), resultado('toolu_D1'), usoRegistrar('toolu_REG')]
    const r = roda(entrada(cenario(linhas)))
    assert.equal(r.rc, 0, naMesma + ' na mesma resposta derrubou o executing-plans de antes: ' + r.err)
  }
})

test('SKILLS TODAS a recusa diz para invocar UMA Skill de cada item (o "ou" é alternativa, não as duas)', () => {
  const r = roda(entrada(cenario([usoRegistrar('toolu_REG')])))
  assert.equal(r.rc, 2, r.err)
  assert.match(r.err, /Invoque uma Skill de cada item/)
  assert.doesNotMatch(r.err, /Invoque cada uma/)
})
