// porta_agent.mjs - hook PreToolUse "porta do Agent" (matcher: Agent|Task).
// Única regra: a Skill superpowers:dispatching-parallel-agents foi invocada NA SESSÃO antes do Agent/Task
// (tool_use estruturado da Skill e tool_result sem erro; menção em texto não conta; Skill e Agent na mesma
// resposta não conta). Uma vez invocada, libera o resto da sessão. Vale do principal (transcript_path) e,
// quando quem chama é um ajudante (agent_id), também do transcript do próprio ajudante.
// Falha fechado: exceção, entrada estranha ou transcript ilegível = nega (exit 2).
// Corte por tempo por fora: /usr/bin/timeout -s KILL 20 ... || exit 2 (ver hook_porta.json).
// Nome da Skill: o prefixado ou o curto da skill gerenciada (porta_skill_aceita.mjs; raiz por argv só em teste);
// o curto precisa da mensagem de diretório base desse tool_use, no mesmo arquivo e nas linhas do mesmo dono.
import fs from 'node:fs'
import path from 'node:path'
import { aceitaSkill, basesDeSkill, raizDoArgv } from './porta_skill_aceita.mjs'

const SKILL = 'superpowers:dispatching-parallel-agents'
const RAIZ = raizDoArgv(process.argv.slice(2))
const PORTAS = new Set(['Agent', 'Task'])

function nega(motivo) {
  process.stderr.write('porta do Agent: ' + motivo + '\n')
  process.exit(2)
}
const temErroNoTexto = c => typeof c === 'string' ? c.includes('<tool_use_error>')
  : Array.isArray(c) ? c.some(x => x && typeof x.text === 'string' && x.text.includes('<tool_use_error>')) : false

// message.id das Skills aceitas nas linhas de "dono" do arquivo; e o message.id do próprio Agent, se já gravado
function confere(texto, dono, toolUseId) {
  const linhas = []
  for (const linha of texto.split('\n')) {
    if (!linha.trim()) continue
    let o
    try { o = JSON.parse(linha) } catch { continue } // linha parcial não conta a favor
    if (o && o.message && Array.isArray(o.message.content) && dono(o)) linhas.push(o)
  }
  const bases = basesDeSkill(linhas)
  const usos = new Map()
  const aceitas = new Set()
  let midProprio = null
  for (const o of linhas) {
    for (const b of o.message.content) {
      if (!b || typeof b !== 'object') continue
      if (o.type === 'assistant' && b.type === 'tool_use' && b.id === toolUseId) midProprio = o.message.id ?? null
      if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'Skill' && b.input && aceitaSkill(b.input.skill, SKILL, { raiz: RAIZ, bases: bases.get(b.id) }) && typeof b.id === 'string') usos.set(b.id, o.message.id ?? null)
      if (o.type === 'user' && b.type === 'tool_result' && usos.has(b.tool_use_id) && b.is_error !== true && !temErroNoTexto(b.content)) aceitas.add(usos.get(b.tool_use_id))
    }
  }
  return { aceitas, midProprio }
}

try {
  const ent = JSON.parse(fs.readFileSync(0, 'utf8'))
  if (!ent || typeof ent !== 'object' || Array.isArray(ent) || typeof ent.tool_name !== 'string') nega('entrada inválida')
  if (!PORTAS.has(ent.tool_name)) process.exit(0)

  const tp = ent.transcript_path
  if (typeof tp !== 'string' || !path.isAbsolute(tp) || !tp.endsWith('.jsonl') || path.normalize(tp) !== tp) nega('transcript_path inválido')
  if (!/^[A-Za-z0-9-]+$/.test(String(ent.session_id || '')) || path.basename(tp) !== ent.session_id + '.jsonl') nega('transcript_path não é o da sessão')
  const ajudante = ent.agent_id !== undefined && ent.agent_id !== null && ent.agent_id !== ''
  if (ajudante && !/^[A-Za-z0-9_-]+$/.test(String(ent.agent_id))) nega('agent_id inválido')

  let texto
  try { texto = fs.readFileSync(tp, 'utf8') } catch { nega('transcript da sessão ilegível') }
  const doPrincipal = confere(texto, o => o.isSidechain === false && o.agentId === undefined, ajudante ? null : ent.tool_use_id)
  let aceitas = doPrincipal.aceitas
  let midProprio = doPrincipal.midProprio
  if (ajudante) {
    const arq = path.join(path.dirname(tp), ent.session_id, 'subagents', `agent-${ent.agent_id}.jsonl`)
    let t2 = ''
    try { t2 = fs.readFileSync(arq, 'utf8') } catch { /* sem transcript do ajudante: vale só o da sessão */ }
    const doAjudante = confere(t2, o => o.isSidechain === true && o.agentId === ent.agent_id, ent.tool_use_id)
    aceitas = new Set([...aceitas, ...doAjudante.aceitas])
    midProprio = doAjudante.midProprio
  }
  if (!aceitas.size) nega('a Skill ' + SKILL + ' não foi invocada nesta sessão. Invoque a Skill e só então dispare ajudantes')
  if (midProprio !== null && ![...aceitas].some(m => m !== midProprio)) nega('Skill e Agent na mesma resposta: leia a Skill primeiro e dispare numa resposta seguinte')
  process.exit(0)
} catch (e) {
  nega('erro na conferência (falha fechado): ' + (e && e.message))
}
