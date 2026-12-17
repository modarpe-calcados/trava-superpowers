// porta.mjs - hook PreToolUse "porta do balcão" (matcher: as ferramentas do balcão).
// Única regra: registrar_red/registrar_green só passam se a Skill superpowers:test-driven-development
// foi invocada NA SESSÃO de quem chama, antes do registro (tool_use estruturado da Skill e tool_result
// sem erro; menção em texto não conta; Skill e registro na mesma resposta não conta).
//  - principal (sem agent_id): linhas do principal em transcript_path;
//  - ajudante (agent_id): linhas dele em <dir da sessão>/<session_id>/subagents/agent-<agent_id>.jsonl.
// As outras ferramentas (juntar, registrar_plano, avisar_coordenador, ...) passam.
// Falha fechado: exceção, entrada estranha ou transcript ilegível = nega (exit 2).
// Corte por tempo por fora: /usr/bin/timeout -s KILL 20 ... || exit 2 (ver hook_porta.json).
// Nome da Skill: o prefixado ou o curto da skill gerenciada (porta_skill_aceita.mjs; raiz por argv só em teste);
// o curto precisa da mensagem de diretório base desse tool_use, nas linhas de quem chama (que vem depois dele).
import fs from 'node:fs'
import path from 'node:path'
import { aceitaSkill, basesDeSkill, raizDoArgv } from './porta_skill_aceita.mjs'

const SKILL = 'superpowers:test-driven-development'
const RAIZ = raizDoArgv(process.argv.slice(2))
const PORTAS = new Set(['mcp__balcao__registrar_red', 'mcp__balcao__registrar_green'])

function nega(motivo) {
  process.stderr.write('porta do balcão: ' + motivo + '\n')
  process.exit(2)
}

const temErroNoTexto = c => typeof c === 'string' ? c.includes('<tool_use_error>')
  : Array.isArray(c) ? c.some(x => x && typeof x.text === 'string' && x.text.includes('<tool_use_error>')) : false

try {
  const ent = JSON.parse(fs.readFileSync(0, 'utf8'))
  if (!ent || typeof ent !== 'object' || Array.isArray(ent) || typeof ent.tool_name !== 'string') nega('entrada inválida')
  if (!PORTAS.has(ent.tool_name)) process.exit(0)

  const tp = ent.transcript_path
  if (typeof tp !== 'string' || !path.isAbsolute(tp) || !tp.endsWith('.jsonl') || path.normalize(tp) !== tp) nega('transcript_path inválido')
  if (!/^[A-Za-z0-9-]+$/.test(String(ent.session_id || '')) || path.basename(tp) !== ent.session_id + '.jsonl') nega('transcript_path não é o da sessão')

  const ajudante = ent.agent_id !== undefined && ent.agent_id !== null && ent.agent_id !== ''
  if (ajudante && !/^[A-Za-z0-9_-]+$/.test(String(ent.agent_id))) nega('agent_id inválido')
  const arq = ajudante ? path.join(path.dirname(tp), ent.session_id, 'subagents', `agent-${ent.agent_id}.jsonl`) : tp
  const deQuemChama = ajudante ? (o => o.isSidechain === true && o.agentId === ent.agent_id)
    : (o => o.isSidechain === false && o.agentId === undefined)

  let texto
  try { texto = fs.readFileSync(arq, 'utf8') } catch { nega('transcript ilegível (' + arq + ')') }

  const linhas = []
  for (const linha of texto.split('\n')) {
    if (!linha.trim()) continue
    let o
    try { o = JSON.parse(linha) } catch { continue } // linha parcial (gravação em andamento) não conta a favor
    if (o && o.message && Array.isArray(o.message.content) && deQuemChama(o)) linhas.push(o)
  }
  const bases = basesDeSkill(linhas)
  const usos = new Map() // tool_use_id da Skill -> message.id
  const aceitas = new Set() // message.id das Skills com resultado OK
  let midProprio = null
  for (const o of linhas) {
    for (const b of o.message.content) {
      if (!b || typeof b !== 'object') continue
      if (o.type === 'assistant' && b.type === 'tool_use' && b.id === ent.tool_use_id) midProprio = o.message.id ?? null
      if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'Skill' && b.input && aceitaSkill(b.input.skill, SKILL, { raiz: RAIZ, bases: bases.get(b.id) }) && typeof b.id === 'string') usos.set(b.id, o.message.id ?? null)
      if (o.type === 'user' && b.type === 'tool_result' && usos.has(b.tool_use_id) && b.is_error !== true && !temErroNoTexto(b.content)) aceitas.add(usos.get(b.tool_use_id))
    }
  }
  if (!aceitas.size) nega('a Skill ' + SKILL + ' não foi invocada nesta sessão antes de registrar. Invoque a Skill e siga o ciclo RED -> GREEN')
  if (midProprio !== null && ![...aceitas].some(m => m !== midProprio)) nega('Skill e registro na mesma resposta: leia a Skill primeiro e registre numa resposta seguinte')
  process.exit(0)
} catch (e) {
  nega('erro na conferência (falha fechado): ' + (e && e.message))
}
