// porta_agent.mjs - hook PreToolUse "porta do Agent" (matcher: Agent|Task).
// Regra: Agent/Task só passa se foram invocadas NA SESSÃO, antes da chamada, a Skill
// superpowers:dispatching-parallel-agents E a skill do plano (executing-plans OU subagent-driven-development).
// Conta só tool_use estruturado da Skill com tool_result sem erro; menção em texto não conta; Skill na mesma
// resposta do Agent não conta. A recusa cita só o que falta. Vale do principal (transcript_path) e, quando quem
// chama é um ajudante (agent_id), também do transcript do próprio ajudante (as duas fontes somam).
// Falha fechado: exceção, entrada estranha ou transcript ilegível = nega (exit 2).
// Corte por tempo por fora: /usr/bin/timeout -s KILL 20 ... || exit 2 (ver hook_porta.json).
// Nome da Skill: o prefixado ou o curto da skill gerenciada (porta_skill_aceita.mjs; raiz por argv só em teste);
// o curto precisa da mensagem de diretório base desse tool_use, no mesmo arquivo e nas linhas do mesmo dono.
import fs from 'node:fs'
import path from 'node:path'
import { aceitaSkill, basesDeSkill, raizDoArgv, linhasDoArquivo, filtroDeLinhas } from './porta_skill_aceita.mjs'

const SP = 'superpowers:'
const SKILL = SP + 'dispatching-parallel-agents'
// SKILLS TODAS: cada grupo é "uma das skills do grupo basta"; todos os grupos são exigidos.
const PLANO_EXEC = [SP + 'executing-plans', SP + 'subagent-driven-development']
const EXIGIDAS = [[SKILL], PLANO_EXEC]
const TODAS = EXIGIDAS.flat()
const RAIZ = raizDoArgv(process.argv.slice(2))
const PORTAS = new Set(['Agent', 'Task'])

// SKILL AJUDANTE (d) (19/12): o arquivo de um ajudante fica em <dir da sessão>/<session_id>/subagents/agent-<id>.jsonl
// ou, ajudante de workflow, em subagents/workflows/<wf>/agent-<id>.jsonl. Procura nos dois; devolve os que existem.
function arquivosDoAjudante(tp, sessao, agente) {
  const sub = path.join(path.dirname(tp), sessao, 'subagents'), nome = `agent-${agente}.jsonl`
  const achados = [path.join(sub, nome)].filter(f => fs.existsSync(f))
  let wfs = []
  try { wfs = fs.readdirSync(path.join(sub, 'workflows')) } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e }
  for (const w of wfs) { const f = path.join(sub, 'workflows', w, nome); if (fs.existsSync(f)) achados.push(f) }
  return achados
}

function nega(motivo) {
  process.stderr.write('porta do Agent: ' + motivo + '\n')
  process.exit(2)
}
const temErroNoTexto = c => typeof c === 'string' ? c.includes('<tool_use_error>')
  : Array.isArray(c) ? c.some(x => x && typeof x.text === 'string' && x.text.includes('<tool_use_error>')) : false

// TRANSCRIPT GRANDE (19/12): o transcript chega como iterável de linhas (linhasDoArquivo: streaming, sem teto) e só
// viram objeto as que podem contar (Skill, o tool_use do próprio Agent, a frase de base e os tool_result deles); sem
// tool_use_id em texto nem null (o principal, quando quem chama é ajudante), sem filtro (lê tudo, como antes).
const filtroPara = toolUseId => typeof toolUseId === 'string' && toolUseId ? filtroDeLinhas(['"Skill"', JSON.stringify(toolUseId)])
  : toolUseId === null || toolUseId === '' ? filtroDeLinhas(['"Skill"', '"id":' + JSON.stringify(toolUseId)]) : null
function lerFonte(arq, filtro) { return linhasDoArquivo(arq, { quer: filtro && filtro.quer }) }

// por skill exigida, os message.id das invocações aceitas nas linhas de "dono" do arquivo; e o message.id do
// próprio Agent, se já gravado
function confere(fonte, filtro, dono, toolUseId) {
  const linhas = []
  for (const linha of fonte) {
    if (!linha.trim()) continue
    let o
    try { o = JSON.parse(linha) } catch { continue } // linha parcial não conta a favor
    if (filtro && o && o.message) filtro.anota(o)
    if (o && o.message && Array.isArray(o.message.content) && dono(o)) linhas.push(o)
  }
  const bases = basesDeSkill(linhas)
  const usos = new Map() // tool_use_id da Skill -> { mid, skill: nome canônico exigido }
  const aceitas = new Map() // skill exigida -> Set de message.id
  let midProprio = null
  for (const o of linhas) {
    for (const b of o.message.content) {
      if (!b || typeof b !== 'object') continue
      if (o.type === 'assistant' && b.type === 'tool_use' && b.id === toolUseId) midProprio = o.message.id ?? null
      if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'Skill' && b.input && typeof b.id === 'string') {
        const skill = TODAS.find(s => aceitaSkill(b.input.skill, s, { raiz: RAIZ, bases: bases.get(b.id) }))
        if (skill) usos.set(b.id, { mid: o.message.id ?? null, skill })
      }
      if (o.type === 'user' && b.type === 'tool_result' && usos.has(b.tool_use_id) && b.is_error !== true && !temErroNoTexto(b.content)) {
        const u = usos.get(b.tool_use_id)
        if (!aceitas.has(u.skill)) aceitas.set(u.skill, new Set())
        aceitas.get(u.skill).add(u.mid)
      }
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

  const idPrincipal = ajudante ? null : ent.tool_use_id
  const fP = filtroPara(idPrincipal)
  let fonte
  try { fonte = lerFonte(tp, fP) } catch { nega('transcript da sessão ilegível') }
  const doPrincipal = confere(fonte, fP, o => o.isSidechain === false && o.agentId === undefined, idPrincipal)
  let aceitas = doPrincipal.aceitas
  let midProprio = doPrincipal.midProprio
  if (ajudante) {
    const achados = arquivosDoAjudante(tp, ent.session_id, ent.agent_id)
    if (achados.length > 1) nega('mais de um arquivo do ajudante ' + ent.agent_id + ': ' + achados.join(', '))
    const fA = filtroPara(ent.tool_use_id)
    let f2 = []
    try { if (achados.length) f2 = lerFonte(achados[0], fA) } catch { /* sem transcript do ajudante: vale só o da sessão */ }
    const doAjudante = confere(f2, fA, o => o.isSidechain === true && o.agentId === ent.agent_id, ent.tool_use_id)
    for (const [s, mids] of doAjudante.aceitas) aceitas.set(s, new Set([...(aceitas.get(s) || []), ...mids]))
    midProprio = doAjudante.midProprio
  }
  const faltam = [], mesma = []
  for (const g of EXIGIDAS) {
    const mids = g.flatMap(s => [...(aceitas.get(s) || [])])
    if (!mids.length) faltam.push(g)
    else if (midProprio !== null && !mids.some(m => m !== midProprio)) mesma.push(g)
  }
  const nomes = gs => gs.map(g => g.join(' ou ')).join('; ')
  if (faltam.length) nega('faltam Skills nesta sessão antes de disparar ajudantes: ' + nomes(faltam) +
    '. Invoque uma Skill de cada item ("ou" = alternativas: basta uma) com a ferramenta Skill (ex.: Skill ' + faltam[0][0] + ') e só então dispare ajudantes numa resposta seguinte')
  if (mesma.length) nega('Skill e Agent na mesma resposta (' + nomes(mesma) + '): leia a Skill primeiro e dispare numa resposta seguinte')
  process.exit(0)
} catch (e) {
  nega('erro na conferência (falha fechado): ' + (e && e.message))
}
