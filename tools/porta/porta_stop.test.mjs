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
import os from 'node:os'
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
const cobertura = id => par(id, 'mcp__balcao__registrar_cobertura')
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

// PORTA COBERTURA: registrar_cobertura grava trabalho como registrar_green e juntar.
test('registrar_cobertura sem verificação depois bloqueia', () => {
  const r = roda(entrada(cenario([...cobertura('c1')])))
  assert.ok(bloqueou(r), 'a sessão gravou cobertura e encerrou sem verificação: ' + JSON.stringify(r))
})

test('verificação depois da cobertura libera', () => {
  assert.ok(liberou(roda(entrada(cenario([...cobertura('c1'), ...verif('v1')])))))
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

// SKILL AJUDANTE (d) (19/12): o trabalho de um ajudante de WORKFLOW (<sessão>/subagents/workflows/<wf>/agent-<id>.jsonl)
// também conta.
test('SKILL AJUDANTE (d): green de um ajudante de workflow conta como trabalho', () => {
  const tp = cenario([...verif('v0')])
  const f = path.join(path.dirname(tp), SESSAO, 'subagents', 'workflows', 'wf_a1b2', `agent-${AGENTE}.jsonl`)
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, green('g1', AGENTE).map(l => JSON.stringify(l)).join('\n') + '\n')
  assert.ok(bloqueou(roda(entrada(tp))))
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

// TRANSCRIPT GRANDE (19/12): sessão que fica dias aberta passa de 64 MB (no PC já há de 200 a 770 MB). A porta lê
// em streaming, sem teto: o tamanho sozinho não bloqueia, e as linhas depois do enchimento contam. Recusa que a Skill
// não resolve (entrada, pasta, arquivo, timestamp) diz o motivo real e nunca manda invocar a Skill.
const MB = 1024 * 1024
// enchimento: pares Read/tool_result do principal (ou do ajudante), ~64 KB por resultado, com acento, até <bytes>
function encher(fd, bytes, ag) {
  const corpo = 'conteúdo lido ' + 'ação€'.repeat(10900)
  const bloco = [uso('tf', 'Read', { file_path: '/x' }, ag), { ...res('tf', ag), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tf', content: corpo }] } }]
    .map(l => JSON.stringify(l)).join('\n') + '\n'
  let n = 0
  while (n < bytes) n += fs.writeSync(fd, bloco)
}
// <dir>/<SESSAO>.jsonl = antes + ~65 MB + depois (e o mesmo para o ajudante, se vier)
function cenarioGrande(dir, antes, depois, ajAntes, ajDepois) {
  const grava = (arq, a, d, ag) => {
    const fd = fs.openSync(arq, 'w')
    try {
      fs.writeSync(fd, a.map(l => JSON.stringify(l) + '\n').join(''))
      encher(fd, 65 * MB, ag)
      fs.writeSync(fd, d.map(l => JSON.stringify(l) + '\n').join(''))
    } finally { fs.closeSync(fd) }
  }
  const tp = path.join(dir, SESSAO + '.jsonl')
  grava(tp, antes, depois)
  if (ajAntes) {
    const sub = path.join(dir, SESSAO, 'subagents'); fs.mkdirSync(sub, { recursive: true })
    grava(path.join(sub, `agent-${AGENTE}.jsonl`), ajAntes, ajDepois, AGENTE)
  }
  assert.ok(fs.statSync(tp).size > 64 * MB)
  return tp
}
const INSTRUCAO = 'Invoque a Skill'
const peloMotivo = (r, trecho) => r.rc === 0 && r.saida && r.saida.decision === 'block' && r.saida.reason.includes(trecho)

test('TRANSCRIPT GRANDE: acima de 64 MB sem trabalho encerra livre', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'porta-stop-grande-'))
  try {
    const r = roda(entrada(cenarioGrande(d, par('t1', 'Read', { file_path: '/x' }), par('t2', 'Read', { file_path: '/y' }))))
    assert.ok(liberou(r), JSON.stringify(r).slice(0, 500))
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('TRANSCRIPT GRANDE: GREEN depois de 65 MB sem verificação bloqueia pelo motivo certo (a verificação)', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'porta-stop-grande-'))
  try {
    const r = roda(entrada(cenarioGrande(d, verif('v0'), green('g1'))))
    assert.ok(bloqueou(r) && peloMotivo(r, 'a verificação não veio depois do último') && !r.saida.reason.includes('grande demais'), JSON.stringify(r).slice(0, 500))
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('TRANSCRIPT GRANDE: GREEN antes e verificação depois de 65 MB libera', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'porta-stop-grande-'))
  try {
    const r = roda(entrada(cenarioGrande(d, green('g1'), verif('v1'))))
    assert.ok(liberou(r), JSON.stringify(r).slice(0, 500))
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('TRANSCRIPT GRANDE: ajudante acima de 64 MB — o GREEN dele depois do enchimento conta, e a verificação do principal depois libera', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'porta-stop-grande-'))
  try {
    const aj = green('ga', AGENTE)
    const r1 = roda(entrada(cenarioGrande(d, [], [], [], aj)))
    assert.ok(bloqueou(r1) && peloMotivo(r1, 'a verificação não veio depois do último'), JSON.stringify(r1).slice(0, 500))
    fs.appendFileSync(path.join(d, SESSAO + '.jsonl'), verif('v1').map(l => JSON.stringify(l) + '\n').join(''))
    const r2 = roda(entrada(path.join(d, SESSAO + '.jsonl')))
    assert.ok(liberou(r2), JSON.stringify(r2).slice(0, 500))
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('recusa que a Skill não resolve diz o motivo real e não manda invocar a Skill', () => {
  const semInstrucao = (r, trecho) => peloMotivo(r, trecho) && !r.saida.reason.includes(INSTRUCAO)
  let r = roda('não é json')
  assert.ok(semInstrucao(r, 'entrada ilegível'), JSON.stringify(r))
  // pasta dos ajudantes ilegível: "subagents" é arquivo, não pasta
  const tp = cenario([...green('g1'), ...verif('v1')])
  fs.mkdirSync(path.join(path.dirname(tp), SESSAO)); fs.writeFileSync(path.join(path.dirname(tp), SESSAO, 'subagents'), 'x')
  r = roda(entrada(tp))
  assert.ok(semInstrucao(r, 'pasta dos ajudantes ilegível'), JSON.stringify(r))
  // transcript que não é arquivo comum
  const dir = path.join(tmpd('porta-stop-dir-'), SESSAO + '.jsonl'); fs.mkdirSync(dir)
  r = roda(entrada(dir))
  assert.ok(semInstrucao(r, 'não é arquivo comum'), JSON.stringify(r))
  // linha de trabalho sem timestamp
  const g = green('g1'); delete g[1].timestamp
  r = roda(entrada(cenario([...g, ...verif('v1')])))
  assert.ok(semInstrucao(r, 'sem timestamp'), JSON.stringify(r))
  // a recusa que a Skill resolve continua mandando invocá-la
  r = roda(entrada(cenario([...green('g2')])))
  assert.ok(peloMotivo(r, INSTRUCAO + ' ' + SKILL), JSON.stringify(r))
})
