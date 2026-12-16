// porta.test.mjs - porta do balcão (PreToolUse de registrar_red/registrar_green), regra simples:
// a Skill superpowers:test-driven-development foi invocada na sessão (com resultado sem erro) antes do
// registro. Vale para o principal (transcript_path) e para o ajudante (transcript do próprio ajudante).
// Não há mais registro de despacho nem exigência de ser subagente.
// Uso: node --test tools/porta/porta.test.mjs   (PORTA_DIR troca a pasta dos ganchos, para sabotagem)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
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

// linhas do principal (isSidechain false) ou do ajudante (isSidechain true, agentId)
const dono = ag => ag ? { isSidechain: true, agentId: ag } : { isSidechain: false }
const usoSkill = (id, skill = SKILL, ag, mid = 'm' + id) => ({ type: 'assistant', ...dono(ag), uuid: 'u' + id,
  message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Skill', input: { skill } }] } })
const resultado = (id, ag, erro = false) => ({ type: 'user', ...dono(ag), uuid: 'r' + id,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: erro, content: erro ? '<tool_use_error>x</tool_use_error>' : 'Launching skill' }] },
  toolUseResult: { success: !erro } })
const usoRegistrar = (id, ag, mid = 'mreg') => ({ type: 'assistant', ...dono(ag), uuid: 'u' + id,
  message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id, name: RED, input: {} }] } })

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
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1')])
  const r = roda(entrada(tp))
  assert.equal(r.rc, 0, r.err)
})

test('principal que invocou a Skill TDD registra GREEN', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1')])
  assert.equal(roda(entrada(tp, { tool_name: GREEN })).rc, 0)
})

test('principal sem a Skill TDD é negado', () => {
  const tp = cenario([{ type: 'user', isSidechain: false, message: { role: 'user', content: 'faça o RED' } }])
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

test('principal não aproveita a Skill invocada só pelo ajudante', () => {
  const tp = cenario([{ type: 'user', isSidechain: false, message: { role: 'user', content: 'x' } }], [usoSkill('toolu_S1', SKILL, AGENTE), resultado('toolu_S1', AGENTE)])
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('Skill de outro nome não conta', () => {
  const tp = cenario([usoSkill('toolu_S1', 'superpowers:brainstorming'), resultado('toolu_S1')])
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('Skill com resultado de erro não conta', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1', undefined, true)])
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('Skill sem resultado não conta', () => {
  const tp = cenario([usoSkill('toolu_S1')])
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('Skill e registro na mesma resposta (message.id) é negado', () => {
  const tp = cenario([usoSkill('toolu_S1', SKILL, undefined, 'mreg'), resultado('toolu_S1'), usoRegistrar('toolu_REG', undefined, 'mreg')])
  const r = roda(entrada(tp))
  assert.equal(r.rc, 2); assert.match(r.err, /mesma resposta/)
})

test('menção à Skill em texto não conta', () => {
  const tp = cenario([{ type: 'assistant', isSidechain: false, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: SKILL }] } }])
  assert.equal(roda(entrada(tp)).rc, 2)
})

test('juntar e as outras ferramentas do balcão passam sem conferência (principal e ajudante)', () => {
  const tp = cenario([])
  for (const t of ['mcp__balcao__juntar', 'mcp__balcao__registrar_plano', 'mcp__balcao__avisar_coordenador', 'mcp__balcao__consultar', 'Read']) {
    assert.equal(roda(entrada(tp, { tool_name: t })).rc, 0, t)
    assert.equal(roda(entrada(tp, { tool_name: t, agent_id: AGENTE })).rc, 0, t + ' (ajudante)')
  }
})

test('agent_id com caminho (travessia) é negado', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1')])
  assert.equal(roda(entrada(tp, { agent_id: '../../x' })).rc, 2)
})

test('transcript_path relativo ou de outra sessão é negado', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1')])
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
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1')])
  fs.appendFileSync(tp, '{"type":"assistant","mess')
  assert.equal(roda(entrada(tp)).rc, 0)
})

// Nome CURTO da Skill (Superpowers como skill gerenciada em /etc/claude-code/.claude/skills, sessão por SSH):
// vale só com a gerenciada de root e hash conferido (ver porta_skill_aceita.test.mjs) E com o Claude Code tendo
// anunciado para esse tool_use o diretório base da gerenciada; a raiz vem por argv.
const CURTO = 'test-driven-development'
// curto com a mensagem de base <base> (sem base: sem a mensagem), nas linhas de <ag> (principal se ausente)
const linhasCurto = (base, ag) => [usoSkill('toolu_S1', CURTO, ag), resultado('toolu_S1', ag), ...(base ? [baseSkill('toolu_S1', base, dono(ag))] : [])]
const comCurto = base => cenario(linhasCurto(base))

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
  assert.equal(roda(entrada(cenario([usoSkill('toolu_S1', 'brainstorming'), resultado('toolu_S1'), baseSkill('toolu_S1', baseGerenciada(outra, 'brainstorming'), dono())])), ['--raiz-gerenciada', outra]).rc, 2)
})

test('nome curto: sem mensagem de base, com base pessoal, de projeto ou de outro tool_use é negado', () => {
  const r = raizGerenciada([CURTO]); const g = ['--raiz-gerenciada', r]
  assert.equal(roda(entrada(comCurto(baseGerenciada(r, CURTO))), g).rc, 0) // controle
  assert.equal(roda(entrada(comCurto()), g).rc, 2)
  assert.equal(roda(entrada(comCurto('/root/.claude/skills/' + CURTO)), g).rc, 2)
  assert.equal(roda(entrada(comCurto('/srv/projeto/.claude/skills/' + CURTO)), g).rc, 2)
  assert.equal(roda(entrada(cenario([...linhasCurto(), baseSkill('toolu_OUTRO', baseGerenciada(r, CURTO), dono())])), g).rc, 2)
  // a base gravada nas linhas do principal não vale para a Skill do ajudante
  assert.equal(roda(entrada(cenario([baseSkill('toolu_S1', baseGerenciada(r, CURTO), dono())], linhasCurto(undefined, AGENTE)), { agent_id: AGENTE }), g).rc, 2)
})

test('prefixado continua passando com qualquer raiz, até inválida', () => {
  const tp = cenario([usoSkill('toolu_S1'), resultado('toolu_S1')])
  assert.equal(roda(entrada(tp), ['--raiz-gerenciada', tmpd('gerenciada-vazia-')]).rc, 0)
  assert.equal(roda(entrada(tp), ['--raiz-gerenciada', 'relativa']).rc, 0)
})
