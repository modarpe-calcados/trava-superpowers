// porta_stop.test.mjs - porta do Stop, regra simples: se a sessão gravou trabalho pelo balcão (registrar_green ou
// juntar com resultado sem erro, do principal ou de um ajudante), o principal só encerra depois de invocar a Skill
// superpowers:verification-before-completion DEPOIS do último trabalho. Sem estado em disco (sem
// /var/lib/balcao-portas/stop) e sem depender de agent_id. A ordem entre arquivos é pelo timestamp das linhas.
// Uso: node --test tools/porta/porta_stop.test.mjs   (PORTA_DIR troca a pasta dos ganchos, para sabotagem)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpd } from './tmp_teste.mjs'
import { raizGerenciada, gravaRoot, skillMd, baseGerenciada, baseSkill } from './gerenciada_teste.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const HOOK = path.join(process.env.PORTA_DIR || AQUI, 'porta_stop.mjs')
const SESSAO = '5a957275-2060-400e-9e66-4fe593a2cf08'
const AGENTE = 'a75ba35730e33605f'
const SKILL = 'superpowers:verification-before-completion'

let relogio = Date.parse('2026-01-10T10:00:00Z')
const ts = () => new Date(relogio += 1000).toISOString()
const dono = ag => ag ? { isSidechain: true, agentId: ag } : { isSidechain: false }
const uso = (id, name, input, ag) => ({ type: 'assistant', ...dono(ag), uuid: 'u' + id, timestamp: ts(),
  message: { id: 'm' + id, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
const res = (id, ag, erro = false) => ({ type: 'user', ...dono(ag), uuid: 'r' + id, timestamp: ts(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: erro, content: erro ? '<tool_use_error>x</tool_use_error>' : 'ok' }] } })
const par = (id, name, input = {}, ag, erro) => [uso(id, name, input, ag), res(id, ag, erro)]
const green = (id, ag, erro) => par(id, 'mcp__balcao__registrar_green', {}, ag, erro)
const juntar = id => par(id, 'mcp__balcao__juntar')
const verif = (id, skill = SKILL, erro) => par(id, 'Skill', { skill }, undefined, erro)

function cenario(principal = [], ajudante = null) {
  const dir = tmpd('porta-stop-')
  const tp = path.join(dir, SESSAO + '.jsonl')
  fs.writeFileSync(tp, principal.map(l => JSON.stringify(l)).join('\n') + '\n')
  if (ajudante) {
    const sub = path.join(dir, SESSAO, 'subagents'); fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(sub, `agent-${AGENTE}.jsonl`), ajudante.map(l => JSON.stringify(l)).join('\n') + '\n')
  }
  return tp
}
const entrada = (tp, extra = {}) => ({ session_id: SESSAO, transcript_path: tp, hook_event_name: 'Stop', stop_hook_active: false, ...extra })
function roda(ent, env = {}, args = []) {
  const r = spawnSync(process.execPath, [HOOK, ...args], { input: typeof ent === 'string' ? ent : JSON.stringify(ent), encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PORTA_STOP_ESTADO: '', PORTA_STOP_LOG: '', ...env } })
  let saida = null
  if (r.stdout.trim()) saida = JSON.parse(r.stdout)
  return { rc: r.status, saida, err: r.stderr || '' }
}
const liberou = r => r.rc === 0 && r.saida === null
const bloqueou = r => r.rc === 0 && r.saida && r.saida.decision === 'block' && r.saida.reason.includes(SKILL)

test('sessão sem trabalho pelo balcão encerra livre', () => {
  const r = roda(entrada(cenario([...par('t1', 'Read', { file_path: '/x' })])))
  assert.ok(liberou(r), JSON.stringify(r))
})

test('registrar_green do principal sem verificação depois bloqueia', () => {
  assert.ok(bloqueou(roda(entrada(cenario([...green('g1')])))))
})

test('juntar sem verificação depois bloqueia', () => {
  assert.ok(bloqueou(roda(entrada(cenario([...juntar('j1')])))))
})

test('verificação depois do último trabalho libera', () => {
  assert.ok(liberou(roda(entrada(cenario([...green('g1'), ...juntar('j1'), ...verif('v1')])))))
})

test('verificação antes do último trabalho não vale', () => {
  assert.ok(bloqueou(roda(entrada(cenario([...green('g1'), ...verif('v1'), ...juntar('j1')])))))
})

test('green de um ajudante (outro arquivo) conta como trabalho, pela ordem do timestamp', () => {
  const p = [...verif('v0')]
  const a = [...green('g1', AGENTE)]
  assert.ok(bloqueou(roda(entrada(cenario(p, a)))))
})

test('verificação do principal depois do green do ajudante libera', () => {
  const a = [...green('g1', AGENTE)]
  const p = [...verif('v1')]
  assert.ok(liberou(roda(entrada(cenario(p, a)))))
})

test('green com erro não é trabalho', () => {
  assert.ok(liberou(roda(entrada(cenario([...green('g1', undefined, true)])))))
})

test('Skill de outro nome ou com erro não conta como verificação', () => {
  assert.ok(bloqueou(roda(entrada(cenario([...green('g1'), ...verif('v1', 'superpowers:brainstorming')])))))
  assert.ok(bloqueou(roda(entrada(cenario([...green('g1'), ...verif('v1', SKILL, true)])))))
})

test('agent_id na entrada não libera: a regra é a mesma', () => {
  assert.ok(bloqueou(roda(entrada(cenario([...green('g1')]), { agent_id: AGENTE }))))
})

test('não usa estado em disco: bloqueia de novo em toda chamada, com PORTA_STOP_ESTADO apontando para lugar inexistente', () => {
  const tp = cenario([...green('g1')])
  for (let i = 0; i < 5; i++) assert.ok(bloqueou(roda(entrada(tp, { stop_hook_active: i > 0 }), { PORTA_STOP_ESTADO: '/nao/existe/stop' })), 'chamada ' + i)
})

test('evento que não é Stop libera', () => {
  assert.ok(liberou(roda(entrada(cenario([...green('g1')]), { hook_event_name: 'SubagentStop' }))))
})

test('entrada ilegível, sem session_id, transcript de outra sessão ou ilegível: bloqueia', () => {
  assert.equal(roda('não é json').saida.decision, 'block')
  assert.equal(roda({ hook_event_name: 'Stop', transcript_path: '/x/' + SESSAO + '.jsonl' }).saida.decision, 'block')
  assert.equal(roda(entrada(cenario([]), { session_id: 'outra' })).saida.decision, 'block')
  assert.equal(roda(entrada('/nao/existe/' + SESSAO + '.jsonl')).saida.decision, 'block')
})

test('linha de trabalho sem timestamp bloqueia (falha fechado)', () => {
  const g = green('g1'); delete g[1].timestamp
  assert.equal(roda(entrada(cenario([...g, ...verif('v1')]))).saida.decision, 'block')
})

// Nome CURTO da Skill (Superpowers como skill gerenciada): só com a gerenciada de root e hash conferido e com a
// mensagem de diretório base da gerenciada para esse tool_use.
const CURTO = 'verification-before-completion'
// verificação curta com a mensagem de base <base> (sem base: sem a mensagem)
const verifCurto = (id, base, skill = CURTO) => [...verif(id, skill), ...(base ? [baseSkill(id, base, { ...dono(), timestamp: ts() })] : [])]

test('verificação com o nome curto da Skill gerenciada (root, hash certo, base gerenciada) libera', () => {
  const g = raizGerenciada([CURTO])
  const r = roda(entrada(cenario([...green('g1'), ...verifCurto('v1', baseGerenciada(g, CURTO))])), {}, ['--raiz-gerenciada', g])
  assert.ok(liberou(r), JSON.stringify(r))
})

test('nome curto sem skill gerenciada, com hash diferente ou outro nome curto bloqueia', () => {
  const vazia = tmpd('gerenciada-vazia-')
  assert.ok(bloqueou(roda(entrada(cenario([...green('g1'), ...verifCurto('v1', baseGerenciada(vazia, CURTO))])), {}, ['--raiz-gerenciada', vazia])))
  const r = raizGerenciada([CURTO]); gravaRoot(skillMd(r, CURTO), 'trocado\n')
  assert.ok(bloqueou(roda(entrada(cenario([...green('g1'), ...verifCurto('v1', baseGerenciada(r, CURTO))])), {}, ['--raiz-gerenciada', r])))
  const outra = raizGerenciada([CURTO, 'brainstorming'])
  assert.ok(bloqueou(roda(entrada(cenario([...green('g1'), ...verifCurto('v1', baseGerenciada(outra, 'brainstorming'), 'brainstorming')])), {}, ['--raiz-gerenciada', outra])))
})

test('nome curto: sem mensagem de base, com base pessoal, de projeto ou de outro tool_use bloqueia', () => {
  const r = raizGerenciada([CURTO]); const g = ['--raiz-gerenciada', r]
  const tp = base => cenario([...green('g1'), ...verifCurto('v1', base)])
  assert.ok(liberou(roda(entrada(tp(baseGerenciada(r, CURTO))), {}, g))) // controle
  assert.ok(bloqueou(roda(entrada(tp()), {}, g)))
  assert.ok(bloqueou(roda(entrada(tp('/root/.claude/skills/' + CURTO)), {}, g)))
  assert.ok(bloqueou(roda(entrada(tp('/srv/projeto/.claude/skills/' + CURTO)), {}, g)))
  assert.ok(bloqueou(roda(entrada(cenario([...green('g1'), ...verifCurto('v1'), baseSkill('outro', baseGerenciada(r, CURTO), { ...dono(), timestamp: ts() })])), {}, g)))
})

test('verificação prefixada continua liberando com qualquer raiz, até inválida', () => {
  const tp = () => cenario([...green('g1'), ...verif('v1')])
  assert.ok(liberou(roda(entrada(tp()), {}, ['--raiz-gerenciada', tmpd('gerenciada-vazia-')])))
  assert.ok(liberou(roda(entrada(tp()), {}, ['--raiz-gerenciada', 'relativa'])))
})
