// porta_agent.test.mjs - porta do Agent (PreToolUse de Agent/Task), regra simples:
// a Skill superpowers:dispatching-parallel-agents foi invocada na sessão (com resultado sem erro) antes do
// primeiro Agent/Task; uma vez invocada, libera o resto da sessão. Ajudante também pode abrir Agent.
// Uso: node --test tools/porta/porta_agent.test.mjs   (PORTA_DIR troca a pasta dos ganchos, para sabotagem)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpd } from './tmp_teste.mjs'
import { raizGerenciada, gravaRoot, skillMd, baseGerenciada, baseSkill } from './gerenciada_teste.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const HOOK = path.join(process.env.PORTA_DIR || AQUI, 'porta_agent.mjs')
const SESSAO = '9fda399f-9c33-4214-a101-a639187a7418'
const AGENTE = 'a75ba35730e33605f'
const SKILL = 'superpowers:dispatching-parallel-agents'

const dono = ag => ag ? { isSidechain: true, agentId: ag } : { isSidechain: false }
const usoSkill = (id, skill = SKILL, ag, mid = 'm' + id) => ({ type: 'assistant', ...dono(ag), uuid: 'u' + id,
  message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Skill', input: { skill } }] } })
const resultado = (id, ag, erro = false) => ({ type: 'user', ...dono(ag), uuid: 'r' + id,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: erro, content: erro ? '<tool_use_error>x</tool_use_error>' : 'Launching skill' }] },
  toolUseResult: { success: !erro } })
const usoAgent = (id, mid, ag) => ({ type: 'assistant', ...dono(ag), uuid: 'u' + id,
  message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { prompt: 'x' } }] } })
const prompt = texto => ({ type: 'user', isSidechain: false, uuid: 'p' + texto.length, message: { role: 'user', content: texto } })
const BOM = [usoSkill('toolu_S1'), resultado('toolu_S1')]

function cenario(principal = [], ajudante = null) {
  const dir = tmpd('porta-agent-')
  const tp = path.join(dir, SESSAO + '.jsonl')
  fs.writeFileSync(tp, principal.map(l => JSON.stringify(l)).join('\n') + '\n')
  if (ajudante) {
    const sub = path.join(dir, SESSAO, 'subagents'); fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(sub, `agent-${AGENTE}.jsonl`), ajudante.map(l => JSON.stringify(l)).join('\n') + '\n')
  }
  return tp
}
const entrada = (tp, extra = {}) => ({ session_id: SESSAO, transcript_path: tp, hook_event_name: 'PreToolUse', tool_name: 'Agent',
  tool_input: { description: 'd', prompt: 'p' }, tool_use_id: 'toolu_AG', ...extra })
function roda(ent, args = []) {
  const r = spawnSync(process.execPath, [HOOK, ...args], { input: typeof ent === 'string' ? ent : JSON.stringify(ent), encoding: 'utf8', timeout: 20000 })
  return { rc: r.status, err: r.stderr || '' }
}
const real = (nome, sid) => { const d = tmpd('porta-real-'); const p = path.join(d, sid + '.jsonl'); fs.copyFileSync(path.join(AQUI, 'fixtures', nome), p); return p }

test('principal com a Skill invocada abre Agent e Task', () => {
  assert.equal(roda(entrada(cenario(BOM))).rc, 0)
  assert.equal(roda(entrada(cenario(BOM), { tool_name: 'Task' })).rc, 0)
})

test('principal sem a Skill é negado no primeiro Agent', () => {
  const r = roda(entrada(cenario([prompt('divida o trabalho')])))
  assert.equal(r.rc, 2); assert.match(r.err, /dispatching-parallel-agents/)
})

test('uma vez por sessão: Skill de antes de um prompt novo do usuário continua valendo', () => {
  assert.equal(roda(entrada(cenario([prompt('primeira tarefa'), ...BOM, usoAgent('toolu_A1', 'mA1'), prompt('segunda tarefa')]))).rc, 0)
})

test('ajudante pode abrir Agent quando a Skill foi invocada na sessão (pelo principal)', () => {
  const r = roda(entrada(cenario(BOM, [prompt('x')]), { agent_id: AGENTE }))
  assert.equal(r.rc, 0, r.err)
})

test('ajudante que invocou a Skill ele mesmo pode abrir Agent', () => {
  const r = roda(entrada(cenario([], [usoSkill('toolu_S2', SKILL, AGENTE), resultado('toolu_S2', AGENTE)]), { agent_id: AGENTE }))
  assert.equal(r.rc, 0, r.err)
})

test('ajudante sem Skill em lugar nenhum da sessão é negado', () => {
  assert.equal(roda(entrada(cenario([prompt('x')], [prompt('y')]), { agent_id: AGENTE })).rc, 2)
})

test('isolation no pedido não é mais conferido', () => {
  assert.equal(roda(entrada(cenario(BOM), { tool_input: { prompt: 'p', isolation: 'worktree' } })).rc, 0)
})

test('Skill de outro nome, com erro ou sem resultado não conta', () => {
  assert.equal(roda(entrada(cenario([usoSkill('toolu_S1', 'superpowers:brainstorming'), resultado('toolu_S1')]))).rc, 2)
  assert.equal(roda(entrada(cenario([usoSkill('toolu_S1'), resultado('toolu_S1', undefined, true)]))).rc, 2)
  assert.equal(roda(entrada(cenario([usoSkill('toolu_S1')]))).rc, 2)
})

test('Skill e Agent na mesma resposta (message.id) é negado', () => {
  const r = roda(entrada(cenario([usoSkill('toolu_S1', SKILL, undefined, 'mX'), resultado('toolu_S1'), usoAgent('toolu_AG', 'mX')])))
  assert.equal(r.rc, 2); assert.match(r.err, /mesma resposta/)
})

test('outras ferramentas passam sem conferência', () => {
  assert.equal(roda(entrada(cenario([]), { tool_name: 'Read' })).rc, 0)
})

test('REAL (sonda 7, caso B): transcript do principal com a Skill aceita passa', () => {
  const sid = '9fda399f-9c33-4214-a101-a639187a7418'
  const r = roda(entrada(real('real_B_skill_depois_agent.jsonl', sid), { session_id: sid, tool_use_id: 'toolu_NOVO' }))
  assert.equal(r.rc, 0, r.err)
})

test('REAL (sonda 7, caso A): transcript do principal sem a Skill é negado', () => {
  const sid = 'aa40c551-2db6-4b40-81dd-28e1b181055f'
  assert.equal(roda(entrada(real('real_A_agent_sem_skill.jsonl', sid), { session_id: sid, tool_use_id: 'toolu_NOVO' })).rc, 2)
})

test('entrada inválida, transcript de outra sessão ou ilegível, agent_id com caminho: nega', () => {
  assert.equal(roda('não é json').rc, 2)
  assert.equal(roda({ session_id: SESSAO }).rc, 2)
  assert.equal(roda(entrada(cenario(BOM), { session_id: 'outra' })).rc, 2)
  assert.equal(roda(entrada('/nao/existe/' + SESSAO + '.jsonl')).rc, 2)
  assert.equal(roda(entrada(cenario(BOM), { agent_id: '../../x' })).rc, 2)
})

// Nome CURTO da Skill (Superpowers como skill gerenciada): só com a gerenciada de root e hash conferido e com a
// mensagem de diretório base da gerenciada para esse tool_use.
const CURTO = 'dispatching-parallel-agents'
const linhasCurto = (base, ag) => [usoSkill('toolu_S1', CURTO, ag), resultado('toolu_S1', ag), ...(base ? [baseSkill('toolu_S1', base, dono(ag))] : [])]
const comCurto = base => cenario(linhasCurto(base))

test('nome curto da Skill gerenciada (root, hash certo, base gerenciada) abre Agent', () => {
  const r = raizGerenciada([CURTO]); const g = ['--raiz-gerenciada', r]
  assert.equal(roda(entrada(comCurto(baseGerenciada(r, CURTO))), g).rc, 0)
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
})

test('prefixado continua abrindo Agent com qualquer raiz, até inválida', () => {
  assert.equal(roda(entrada(cenario(BOM)), ['--raiz-gerenciada', tmpd('gerenciada-vazia-')]).rc, 0)
  assert.equal(roda(entrada(cenario(BOM)), ['--raiz-gerenciada', 'relativa']).rc, 0)
})
