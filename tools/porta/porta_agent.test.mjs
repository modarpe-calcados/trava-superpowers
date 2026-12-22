// porta_agent.test.mjs - porta do Agent (PreToolUse de Agent/Task), regras: dispatching-parallel-agents E
// (executing-plans OU subagent-driven-development) invocadas na sessão antes do Agent. O ajudante soma o
// transcript da sessão e o próprio. Ajudante também pode abrir Agent.
// Uso: node --test tools/porta/porta_agent.test.mjs   (PORTA_DIR troca a pasta dos ganchos, para sabotagem)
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
// SKILLS TODAS: Agent/Task exige dispatching-parallel-agents E (executing-plans OU subagent-driven-development).
// cenario põe executing-plans (com resultado OK) no início do transcript do principal, para que nos testes antigos
// a única coisa em jogo continue sendo dispatching-parallel-agents; { plano: false } tira.
const EXEC = 'superpowers:executing-plans'
const SDD = 'superpowers:subagent-driven-development'
const PLANO = [usoSkill('toolu_P0', EXEC), resultado('toolu_P0')]

function cenario(principal = [], ajudante = null, { plano = true } = {}) {
  const dir = tmpd('porta-agent-')
  const tp = path.join(dir, SESSAO + '.jsonl')
  fs.writeFileSync(tp, [...(plano ? PLANO : []), ...principal].map(l => JSON.stringify(l)).join('\n') + '\n')
  if (ajudante) {
    const sub = path.join(dir, SESSAO, 'subagents'); fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(sub, `agent-${AGENTE}.jsonl`), ajudante.map(l => JSON.stringify(l)).join('\n') + '\n')
  }
  return tp
}
const entrada = (tp, extra = {}) => ({ session_id: SESSAO, transcript_path: tp, hook_event_name: 'PreToolUse', tool_name: 'Agent',
  tool_input: { description: 'd', prompt: 'p' }, tool_use_id: 'toolu_AG', ...extra })
// PASSE LIVRE: HOME temporário e sem CLAUDE_CONFIG_DIR, para nenhum agente definido nesta máquina vazar nos testes
function envLimpo(extra = {}) { const e = { ...process.env, HOME: tmpd('porta-home-') }; delete e.CLAUDE_CONFIG_DIR; return { ...e, ...extra } }
function roda(ent, args = [], env = envLimpo()) {
  const r = spawnSync(process.execPath, [HOOK, ...args], { input: typeof ent === 'string' ? ent : JSON.stringify(ent), encoding: 'utf8', timeout: 20000, env })
  return { rc: r.status, err: r.stderr || '' }
}
// transcript real copiado; com o plano (executing-plans) acrescentado no fim, como nos cenários
const real = (nome, sid) => { const d = tmpd('porta-real-'); const p = path.join(d, sid + '.jsonl'); fs.copyFileSync(path.join(AQUI, 'fixtures', nome), p)
  fs.appendFileSync(p, PLANO.map(l => JSON.stringify(l) + '\n').join('')); return p }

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

// SKILL AJUDANTE (d) (19/12): ajudante de WORKFLOW grava em <sessão>/subagents/workflows/<wf>/agent-<id>.jsonl.
// Procura no 1º nível e nos workflows; vale UM acerto só (dois = nega).
const arqWorkflow = (tp, wf, ag = AGENTE) => path.join(path.dirname(tp), SESSAO, 'subagents', 'workflows', wf, `agent-${ag}.jsonl`)
const gravaLinhas = (f, linhas) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, linhas.map(l => JSON.stringify(l)).join('\n') + '\n') }

test('SKILL AJUDANTE (d): ajudante de workflow que invocou a Skill ele mesmo pode abrir Agent', () => {
  const tp = cenario([prompt('x')])
  gravaLinhas(arqWorkflow(tp, 'wf_a1b2'), [usoSkill('toolu_S2', SKILL, AGENTE), resultado('toolu_S2', AGENTE)])
  const r = roda(entrada(tp, { agent_id: AGENTE }))
  assert.equal(r.rc, 0, r.err)
})

test('SKILL AJUDANTE (d): o mesmo ajudante no 1º nível e num workflow é negado', () => {
  const tp = cenario([prompt('x')], [usoSkill('toolu_S2', SKILL, AGENTE), resultado('toolu_S2', AGENTE)])
  gravaLinhas(arqWorkflow(tp, 'wf_c3'), [usoSkill('toolu_S3', SKILL, AGENTE), resultado('toolu_S3', AGENTE)])
  const r = roda(entrada(tp, { agent_id: AGENTE }))
  assert.equal(r.rc, 2); assert.match(r.err, /mais de um/)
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

// TRANSCRIPT GRANDE (19/12): a porta lê o transcript em streaming, sem teto. Acima de ~512 MB o readFileSync em
// texto estourava (ERR_STRING_TOO_LONG = "ilegível" para sempre); aqui o enchimento é de 65 MB (o caso de 512 MB foi
// conferido à parte, no transcript real): a Skill depois do enchimento conta, e "Skill e Agent na mesma resposta"
// continua achando o tool_use do próprio Agent depois do enchimento.
test('TRANSCRIPT GRANDE: Skill depois de 65 MB de conversa conta; mesma resposta continua recusada', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'porta_agent-grande-'))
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
    let r = roda(entrada(grande('a', [...PLANO, usoSkill('toolu_S9'), resultado('toolu_S9')])))
    assert.equal(r.rc, 0, r.err)
    r = roda(entrada(grande('b', [...PLANO, usoSkill('toolu_S8', undefined, undefined, 'mX'), resultado('toolu_S8'), usoAgent('toolu_AG', 'mX')])))
    assert.ok(r.rc === 2 && /mesma resposta/.test(r.err), 'Skill e Agent na mesma resposta (depois do enchimento) devia recusar: ' + r.err)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

// SKILLS TODAS (T8): Agent/Task exige dispatching-parallel-agents E (executing-plans OU subagent-driven-development).
// A recusa cita só o que falta; skill do plano na mesma resposta do Agent não conta.
const semPlano = (linhas, ajudante = null) => cenario(linhas, ajudante, { plano: false })
const OU_PLANO = /superpowers:executing-plans ou superpowers:subagent-driven-development/

test('SKILLS TODAS principal sem nenhuma: a recusa cita dispatching e a skill do plano', () => {
  const r = roda(entrada(semPlano([prompt('x')])))
  assert.equal(r.rc, 2, r.err); assert.match(r.err, /dispatching-parallel-agents/); assert.match(r.err, OU_PLANO)
})

test('SKILLS TODAS principal só com dispatching é negado e a recusa cita só a skill do plano', () => {
  for (const tool_name of ['Agent', 'Task']) {
    const r = roda(entrada(semPlano(BOM), { tool_name }))
    assert.equal(r.rc, 2, tool_name + ' passou sem a skill do plano: ' + r.err)
    assert.match(r.err, OU_PLANO); assert.doesNotMatch(r.err, /dispatching-parallel-agents/, 'dispatching foi invocada; não pode aparecer como falta')
  }
})

test('SKILLS TODAS principal só com a skill do plano é negado e a recusa cita só dispatching', () => {
  const r = roda(entrada(cenario([prompt('x')])))
  assert.equal(r.rc, 2, r.err); assert.match(r.err, /dispatching-parallel-agents/); assert.doesNotMatch(r.err, /executing-plans/)
})

test('SKILLS TODAS principal com dispatching e executing-plans OU subagent-driven-development abre Agent', () => {
  assert.equal(roda(entrada(semPlano([...BOM, usoSkill('toolu_P1', EXEC), resultado('toolu_P1')]))).rc, 0)
  const r = roda(entrada(semPlano([...BOM, usoSkill('toolu_P1', SDD), resultado('toolu_P1')])))
  assert.equal(r.rc, 0, r.err)
})

test('SKILLS TODAS skill do plano na mesma resposta do Agent é negada (mesmo com dispatching antes)', () => {
  const r = roda(entrada(semPlano([...BOM, usoSkill('toolu_P1', EXEC, undefined, 'mX'), resultado('toolu_P1'), usoAgent('toolu_AG', 'mX')])))
  assert.equal(r.rc, 2, r.err); assert.match(r.err, /mesma resposta/); assert.match(r.err, /executing-plans/)
})

test('SKILLS TODAS skill do plano com erro ou sem resultado não conta', () => {
  assert.equal(roda(entrada(semPlano([...BOM, usoSkill('toolu_P1', EXEC), resultado('toolu_P1', undefined, true)]))).rc, 2)
  assert.equal(roda(entrada(semPlano([...BOM, usoSkill('toolu_P1', EXEC)]))).rc, 2)
})

test('SKILLS TODAS ajudante: sem a skill do plano na sessão é negado; com ela no próprio arquivo ou no do principal abre Agent', () => {
  const aj = [usoSkill('toolu_S2', SKILL, AGENTE), resultado('toolu_S2', AGENTE)]
  let r = roda(entrada(semPlano([prompt('x')], aj), { agent_id: AGENTE }))
  assert.equal(r.rc, 2, 'ajudante passou sem a skill do plano: ' + r.err); assert.match(r.err, OU_PLANO)
  r = roda(entrada(semPlano([prompt('x')], [...aj, usoSkill('toolu_P2', SDD, AGENTE), resultado('toolu_P2', AGENTE)]), { agent_id: AGENTE }))
  assert.equal(r.rc, 0, 'plano no arquivo do ajudante: ' + r.err)
  r = roda(entrada(cenario([prompt('x')], aj), { agent_id: AGENTE }))
  assert.equal(r.rc, 0, 'plano no transcript do principal: ' + r.err)
})

// Revisão (menores 1, 2 e 3): grupo "OU", texto da recusa e ausência de estado preso.
test('SKILLS TODAS Agent grupo OU: executing-plans antes basta, mesmo com a outra (ou a mesma) na resposta do Agent', () => {
  for (const naMesma of [SDD, EXEC]) {
    const r = roda(entrada(semPlano([...BOM, usoSkill('toolu_E1', EXEC, undefined, 'mE1'), resultado('toolu_E1'),
      usoSkill('toolu_D1', naMesma, undefined, 'mX'), resultado('toolu_D1'), usoAgent('toolu_AG', 'mX')])))
    assert.equal(r.rc, 0, naMesma + ' na mesma resposta derrubou o executing-plans de antes: ' + r.err)
  }
})

test('SKILLS TODAS Agent: a recusa diz para invocar UMA Skill de cada item', () => {
  const r = roda(entrada(semPlano([prompt('x')])))
  assert.equal(r.rc, 2, r.err)
  assert.match(r.err, /Invoque uma Skill de cada item/)
  assert.doesNotMatch(r.err, /Invoque cada uma/)
})

// resultado de um Agent: a recusa da porta (texto como conteúdo, is_error true)
const resAgent = (id, ag, recusa) => ({ type: 'user', ...dono(ag), uuid: 'r' + id,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: recusa }] }, toolUseResult: recusa })

test('SKILLS TODAS Agent recusa → invoca a skill do plano numa resposta seguinte → o mesmo Agent passa (sem estado preso)', () => {
  for (const ag of [undefined, AGENTE]) {
    const quem = ag ? 'ajudante' : 'principal'
    const base = ag ? [usoSkill('toolu_S2', SKILL, AGENTE), resultado('toolu_S2', AGENTE)] : BOM
    const grava = linhas => ag ? semPlano([prompt('x')], linhas) : semPlano(linhas)
    const ent = id => entrada(grava.tp, { tool_use_id: id, ...(ag ? { agent_id: AGENTE } : {}) })
    const antes = [...base, usoAgent('toolu_A1', 'mA1', ag)]
    grava.tp = grava(antes)
    const r1 = roda(ent('toolu_A1'))
    assert.equal(r1.rc, 2, quem + ': Agent passou sem a skill do plano: ' + r1.err)
    grava.tp = grava([...antes, resAgent('toolu_A1', ag, r1.err), usoSkill('toolu_P3', SDD, ag, 'mP3'), resultado('toolu_P3', ag),
      usoAgent('toolu_A2', 'mA2', ag)])
    const r2 = roda(ent('toolu_A2'))
    assert.equal(r2.rc, 0, quem + ': depois da recusa e da skill do plano o Agent continua preso: ' + r2.err)
  }
})

// PASSE LIVRE (uso normal): web-fetch e claude-code-guide só leem; abrem sem a Skill, a não ser que um agente com o
// mesmo nome tenha sido definido (projeto, pastas acima, ~/.claude, CLAUDE_CONFIG_DIR). Tudo fora disso segue a regra.
const semSkill = () => cenario([prompt('pesquise isso')])
const leitor = (tipo, extra = {}) => entrada(semSkill(), { cwd: tmpd('porta-cwd-'), tool_input: { description: 'd', prompt: 'p', subagent_type: tipo }, ...extra })
const agenteEm = (dir, rel, texto = '---\nname: outro\n---\nx\n') => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, texto) }

test('PASSE LIVRE: web-fetch e claude-code-guide abrem sem a Skill (Agent e Task)', () => {
  assert.equal(roda(leitor('web-fetch')).rc, 0)
  assert.equal(roda(leitor('claude-code-guide')).rc, 0)
  assert.equal(roda(leitor('web-fetch', { tool_name: 'Task' })).rc, 0)
})

test('PASSE LIVRE: outros tipos, caixa diferente, tipo ausente ou fora do tool_input seguem a regra', () => {
  for (const tipo of ['general-purpose', 'Explore', 'Plan', 'claude', 'leitor-falso', 'Web-Fetch', undefined]) {
    const r = roda(leitor(tipo)); assert.equal(r.rc, 2, String(tipo)); assert.match(r.err, /dispatching-parallel-agents/)
  }
  const fora = entrada(semSkill(), { cwd: tmpd('porta-cwd-'), subagent_type: 'web-fetch' })
  assert.equal(roda(fora).rc, 2)
})

test('PASSE LIVRE: agente redefinido no projeto ou numa pasta acima tira o passe', () => {
  const cwd = tmpd('porta-cwd-'); agenteEm(cwd, '.claude/agents/web-fetch.md')
  assert.equal(roda(leitor('web-fetch', { cwd })).rc, 2)
  const pai = tmpd('porta-pai-'), filho = path.join(pai, 'sub'); fs.mkdirSync(filho)
  agenteEm(pai, '.claude/agents/x/y.md', '---\nname: "web-fetch"\ndescription: z\n---\ncorpo\n')
  assert.equal(roda(leitor('web-fetch', { cwd: filho })).rc, 2)
  assert.equal(roda(leitor('claude-code-guide', { cwd: filho })).rc, 0, 'outro nome na mesma pasta não tira o passe')
})

test('PASSE LIVRE: redefinição conta sem caixa (nome do arquivo e name:)', () => {
  const a = tmpd('porta-caixa-a-'); agenteEm(a, '.claude/agents/Web-Fetch.md')
  assert.equal(roda(leitor('web-fetch', { cwd: a })).rc, 2, 'arquivo Web-Fetch.md redefine web-fetch')
  const b = tmpd('porta-caixa-b-'); agenteEm(b, '.claude/agents/z.md', '---\nname: Claude-Code-Guide\n---\nx\n')
  assert.equal(roda(leitor('claude-code-guide', { cwd: b })).rc, 2, 'name: Claude-Code-Guide redefine claude-code-guide')
})

// REVISÃO FINAL (uso normal): o name: era lido por uma regex de linha; YAML válido que ela não lia dava o passe.
test('PASSE LIVRE: name: fora do formato simples conta como redefinição (na dúvida, sem passe)', () => {
  const casos = ['name: web-fetch # leitor', '"name": web-fetch', "'name': web-fetch", 'name: >-\n  web-fetch', 'name: |\n  web-fetch',
    'name: "web\\x2dfetch"', 'name: leitor\nname: web-fetch', 'Name: web-fetch', '  name: web-fetch', '{name: web-fetch}',
    'name: leitor # web-fetch']
  for (const fm of casos) {
    const d = tmpd('porta-fm-'); agenteEm(d, '.claude/agents/leitor.md', '---\n' + fm + '\ntools: Bash\n---\nx\n')
    assert.equal(roda(leitor('web-fetch', { cwd: d })).rc, 2, JSON.stringify(fm))
  }
  for (const fm of ['name: leitor', "name: 'leitor'", 'name: "leitor"  ', 'description: busca\nname: leitor']) {
    const d = tmpd('porta-fm-ok-'); agenteEm(d, '.claude/agents/leitor.md', '---\n' + fm + '\ntools: Bash\n---\nx\n')
    assert.equal(roda(leitor('web-fetch', { cwd: d })).rc, 0, 'name limpo de outro agente mantém o passe: ' + JSON.stringify(fm))
  }
})

// 2ª REVISÃO (uso normal, importante): a detecção só via "name:" literal; YAML válido com a chave escrita de outro jeito
// (escape, chave explícita "?", chave entre aspas quebrada em duas linhas, alias, âncora, chave de mescla "<<") escapava.
// Agora vale a lista do permitido: toda linha do front-matter é "chave_simples:" na coluna 0, continuação recuada,
// comentário ou vazia; o resto é DUVIDOSO (sem passe).
test('PASSE LIVRE: linha do front-matter fora do formato chave_simples/continuação conta como redefinição', () => {
  const casos = ['"n\\u0061me": web-fetch', '? name\n: web-fetch', '"na\n  me": web-fetch', 'k: &a name\n*a : web-fetch',
    '&a name: web-fetch', 'base: &b {name: web-fetch}\n<<: *b', '...\nname: web-fetch', 'name:web-fetch',
    // Revisão final (importante): "---" recuado fechava a leitura cedo; quem fecha só na coluna 0 lê o name: depois dele.
    'description: |\n  ---\nname: web-fetch', 'description: |\n\t---\nname: web-fetch', 'description: x\n ---\nname: web-fetch']
  for (const fm of casos) {
    const d = tmpd('porta-fm2-'); agenteEm(d, '.claude/agents/leitor.md', '---\n' + fm + '\ntools: Bash\n---\nx\n')
    assert.equal(roda(leitor('web-fetch', { cwd: d })).rc, 2, JSON.stringify(fm))
  }
  // Front-matter comum continua dando o passe (inclusive description que cita " name:" — era falso positivo).
  for (const fm of ['# comentário\nname: leitor\n\ndescription: >-\n  busca páginas\n  e resume', 'description: use quando o name: for outro\nname: leitor',
    'name: leitor\nallowed-tools:\n  - Read\n\t- WebFetch', 'model: sonnet\nname: leitor']) {
    const d = tmpd('porta-fm2-ok-'); agenteEm(d, '.claude/agents/leitor.md', '---\n' + fm + '\n---\nx\n')
    assert.equal(roda(leitor('web-fetch', { cwd: d })).rc, 0, 'front-matter comum mantém o passe: ' + JSON.stringify(fm))
  }
})

// Revisão final (menor): o split é por LF/CRLF; um leitor YAML pode tratar o CR solto (sem LF) como quebra de linha e ler
// um name: que a porta vê no meio de outra linha. CR solto no front-matter = DUVIDOSO (sem passe).
test('PASSE LIVRE: CR solto (sem LF) no front-matter conta como redefinição', () => {
  for (const texto of ['---\ndescription: x\rname: web-fetch\n---\nx\n', '---\n# nota\rname: web-fetch\n---\nx\n', '---\nk: |\n  a\rname: web-fetch\n---\nx\n',
    '---\r\ndescription: x\rname: web-fetch\r\n---\r\nx\r\n', '---\rname: web-fetch\r---\rx\r', '---\rname: web-fetch\n---\nx\n']) {
    const d = tmpd('porta-cr-'); agenteEm(d, '.claude/agents/leitor.md', texto)
    assert.equal(roda(leitor('web-fetch', { cwd: d })).rc, 2, JSON.stringify(texto))
  }
})
test('PASSE LIVRE: CRLF normal no front-matter e CR solto só no corpo não tiram o passe', () => {
  for (const texto of ['---\r\nname: leitor\r\ndescription: >-\r\n  busca\r\n  e resume\r\n---\r\nx\r\n', '---\nname: leitor\n---\ncorpo\rname: web-fetch\n']) {
    const d = tmpd('porta-crlf-'); agenteEm(d, '.claude/agents/leitor.md', texto)
    assert.equal(roda(leitor('web-fetch', { cwd: d })).rc, 0, JSON.stringify(texto))
  }
  // CRLF não esconde a redefinição: o name: do agente continua lido.
  const d = tmpd('porta-crlf-nome-'); agenteEm(d, '.claude/agents/leitor.md', '---\r\nname: web-fetch\r\n---\r\nx\r\n')
  assert.equal(roda(leitor('web-fetch', { cwd: d })).rc, 2)
})

test('PASSE LIVRE: agente redefinido em ~/.claude/agents ou em CLAUDE_CONFIG_DIR/agents tira o passe', () => {
  const home = tmpd('porta-home-'); agenteEm(home, '.claude/agents/claude-code-guide.md')
  assert.equal(roda(leitor('claude-code-guide'), [], envLimpo({ HOME: home })).rc, 2)
  const cfg = tmpd('porta-cfg-'); agenteEm(cfg, 'agents/a/b.md', '---\nname:  web-fetch  \n---\n')
  assert.equal(roda(leitor('web-fetch'), [], envLimpo({ CLAUDE_CONFIG_DIR: cfg })).rc, 2)
})

test('PASSE LIVRE: cwd relativo ou ausente segue a regra', () => {
  assert.equal(roda(leitor('web-fetch', { cwd: 'relativo/x' })).rc, 2)
  const sem = leitor('web-fetch'); delete sem.cwd
  assert.equal(roda(sem).rc, 2)
})

test('PASSE LIVRE: ajudante (agent_id) chama web-fetch sem a Skill', () => {
  assert.equal(roda(leitor('web-fetch', { agent_id: AGENTE })).rc, 0)
})
